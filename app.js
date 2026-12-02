/* FitTrack: offline personal fitness & nutrition tracker.
   All data stays in this browser's IndexedDB. No server. */
'use strict';
const APP_VERSION = '1.0.0';
const KCAL_PER_KG = 7700; // energy density of body-mass change (Wishnofsky 1958; ~3500 kcal/lb)

/* ---------- MET presets (Compendium of Physical Activities, Ainsworth 2011 / Herrmann 2024) ---------- */
const MET_PRESETS = [
  ['Walking, slow (3.2 km/h)', 2.8], ['Walking, moderate (4.8 km/h)', 3.5], ['Walking, brisk (5.6 km/h)', 4.3],
  ['Walking, very brisk (6.4 km/h)', 5.0], ['Hiking, cross-country', 6.0], ['Stair climbing, slow', 4.0],
  ['Running, 8 km/h', 8.3], ['Running, 9.7 km/h', 9.8], ['Running, 11.3 km/h', 11.0], ['Running, 12.9 km/h', 11.8],
  ['Cycling, leisure < 16 km/h', 4.0], ['Cycling, 16–19 km/h', 6.8], ['Cycling, 19–22 km/h', 8.0], ['Stationary bike, moderate', 6.8],
  ['Swimming, freestyle, light/moderate', 5.8], ['Swimming, freestyle, vigorous', 9.8], ['Swimming, leisurely', 6.0],
  ['Resistance training, moderate', 3.5], ['Resistance training, vigorous', 6.0], ['Circuit training / HIIT', 8.0],
  ['Elliptical trainer, moderate', 5.0], ['Rope jumping, moderate', 11.8], ['Aerobic dance', 7.3], ['Yoga, hatha', 2.5],
  ['Badminton, social', 5.5], ['Badminton, competitive', 7.0], ['Football / futsal, casual', 7.0], ['Basketball, game', 8.0],
  ['Table tennis', 4.0], ['Tennis, singles', 8.0], ['Golf, walking', 4.8], ['Gardening, general', 3.8],
  ['House cleaning, general', 3.3], ['Site inspection, walking & climbing', 4.0]
];

/* ---------- small helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const num = v => (v === '' || v == null || isNaN(Number(v))) ? null : Number(v);
const fmt = (v, d = 0) => v == null || !isFinite(v) ? '–' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const sgn = (v, d = 0) => v == null || !isFinite(v) ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + fmt(Math.abs(v), d);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function todayISO() { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
const dayMs = 86400000;
const toUTC = iso => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const fromUTC = t => new Date(t).toISOString().slice(0, 10);
const addDays = (iso, n) => fromUTC(toUTC(iso) + n * dayMs);
const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / dayMs);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = iso => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}`;
const longDate = iso => { const d = new Date(toUTC(iso)); return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2600); }

/* ---------- IndexedDB ---------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const rq = indexedDB.open('fittrack', 1);
      rq.onupgradeneeded = () => {
        const db = rq.result;
        db.createObjectStore('body', { keyPath: 'date' });
        db.createObjectStore('meals', { keyPath: 'id' }).createIndex('date', 'date');
        db.createObjectStore('activities', { keyPath: 'id' }).createIndex('date', 'date');
        db.createObjectStore('settings', { keyPath: 'key' });
      };
      rq.onsuccess = () => { this.db = rq.result; res(); };
      rq.onerror = () => rej(rq.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode); const s = t.objectStore(store);
      const out = fn(s); t.oncomplete = () => res(out && out.result !== undefined ? out.result : out); t.onerror = () => rej(t.error);
    });
  },
  all(store) { return this.tx(store, 'readonly', s => s.getAll()); },
  put(store, v) { return this.tx(store, 'readwrite', s => s.put(v)); },
  putMany(store, arr) { return this.tx(store, 'readwrite', s => { arr.forEach(v => s.put(v)); }); },
  del(store, k) { return this.tx(store, 'readwrite', s => s.delete(k)); },
  clear(store) { return this.tx(store, 'readwrite', s => s.clear()); }
};

/* ---------- state ---------- */
const S = { body: [], meals: [], acts: [], profile: {}, lastBackup: null, range: 30, histDays: 14, form: 'body' };
const DEFAULT_PROFILE = { sex: '', birthdate: '', height_cm: null, target_kg: null, pal: 1.2, bmr_eq: 'mifflin', bmi_std: 'asia2004', goal_rate: -0.5, protein_gkg: 1.6 };

async function loadAll() {
  const [body, meals, acts, settings] = await Promise.all([DB.all('body'), DB.all('meals'), DB.all('activities'), DB.all('settings')]);
  S.body = body.sort((a, b) => a.date.localeCompare(b.date));
  S.meals = meals; S.acts = acts;
  const sm = Object.fromEntries(settings.map(x => [x.key, x.value]));
  S.profile = Object.assign({}, DEFAULT_PROFILE, sm.profile || {});
  S.lastBackup = sm.lastBackup || null;
}

/* ---------- science ---------- */
const Sci = {
  ageAt(iso) {
    const b = S.profile.birthdate; if (!b) return null;
    let a = +iso.slice(0, 4) - +b.slice(0, 4);
    if (iso.slice(5) < b.slice(5)) a--; return a;
  },
  bmi: (kg, cm) => kg && cm ? kg / (cm / 100) ** 2 : null,
  // US Navy circumference method, metric (Hodgdon & Beckett 1984)
  navyBF(sex, h, waist, neck, hip) {
    if (!h || !waist || !neck) return null;
    if (sex === 'male') { if (waist - neck <= 0) return null; return 495 / (1.0324 - 0.19077 * Math.log10(waist - neck) + 0.15456 * Math.log10(h)) - 450; }
    if (sex === 'female') { if (!hip || waist + hip - neck <= 0) return null; return 495 / (1.29579 - 0.35004 * Math.log10(waist + hip - neck) + 0.22100 * Math.log10(h)) - 450; }
    return null;
  },
  mifflin(sex, kg, cm, age) {
    if (!kg || !cm || age == null || !sex) return null;
    return 10 * kg + 6.25 * cm - 5 * age + (sex === 'male' ? 5 : -161);
  },
  katch: (kg, bf) => kg && bf != null ? 370 + 21.6 * kg * (1 - bf / 100) : null,
  bmiClass(b) {
    if (b == null) return null; const std = S.profile.bmi_std;
    if (b < 18.5) return ['Underweight', 'warn'];
    if (std === 'who') return b < 25 ? ['Normal', 'good'] : b < 30 ? ['Overweight', 'warn'] : b < 35 ? ['Obese I', 'bad'] : b < 40 ? ['Obese II', 'bad'] : ['Obese III', 'bad'];
    if (std === 'ap2000') return b < 23 ? ['Normal', 'good'] : b < 25 ? ['At risk (overweight)', 'warn'] : b < 30 ? ['Obese I', 'bad'] : ['Obese II', 'bad'];
    return b < 23 ? ['Low risk', 'good'] : b < 27.5 ? ['Increased risk', 'warn'] : ['High risk', 'bad'];
  },
  bmiCuts() { const s = S.profile.bmi_std; return s === 'who' ? [18.5, 25, 30] : s === 'ap2000' ? [18.5, 23, 25] : [18.5, 23, 27.5]; },
  whtrClass: r => r == null ? null : r < 0.4 ? ['Check: low', 'warn'] : r < 0.5 ? ['Healthy', 'good'] : r < 0.6 ? ['Increased risk', 'warn'] : ['High risk', 'bad'],
  waistClass(w) { const sx = S.profile.sex; if (w == null || !sx) return null; const c = sx === 'male' ? 90 : 80; return w >= c ? [`≥ ${c} cm (IDF Asian)`, 'bad'] : [`< ${c} cm (IDF Asian)`, 'good']; },
  whrClass(r) { const sx = S.profile.sex; if (r == null || !sx) return null; const c = sx === 'male' ? 0.90 : 0.85; return r >= c ? [`≥ ${c.toFixed(2)} increased`, 'bad'] : [`< ${c.toFixed(2)} OK`, 'good']; },
  // ordinary least-squares slope of y on x
  slope(pts) {
    const n = pts.length; if (n < 2) return null;
    const mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
    let sxy = 0, sxx = 0; pts.forEach(([x, y]) => { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; });
    return sxx ? sxy / sxx : null;
  }
};

/* Build one record per calendar day from first data to today, with all derived quantities. */
function buildDays() {
  const today = todayISO();
  const dates = [...S.body.map(b => b.date), ...S.meals.map(m => m.date), ...S.acts.map(a => a.date)];
  const first = dates.length ? dates.reduce((a, b) => a < b ? a : b) : today;
  const start = first < today ? first : today;
  const n = diffDays(start, today) + 1;
  const bodyBy = Object.fromEntries(S.body.map(b => [b.date, b]));
  const mealsBy = {}, actsBy = {};
  S.meals.forEach(m => (mealsBy[m.date] ||= []).push(m));
  S.acts.forEach(a => (actsBy[a.date] ||= []).push(a));
  const P = S.profile, H = num(P.height_cm), pal = num(P.pal) || 1.2;
  const days = [];
  let lastBF = null, lastWaist = null, lastHip = null, lastTrend = null;
  for (let i = 0; i < n; i++) {
    const date = addDays(start, i), b = bodyBy[date] || {};
    const ms = mealsBy[date] || [], as = actsBy[date] || [];
    const d = { date, weight: num(b.weight_kg), waist: num(b.waist_cm), hip: num(b.hip_cm), neck: num(b.neck_cm) };
    d.bfMeasured = num(b.bodyfat_pct);
    d.bfNavy = Sci.navyBF(P.sex, H, d.waist, d.neck, d.hip);
    d.bf = d.bfMeasured ?? d.bfNavy;
    if (d.bf != null) lastBF = d.bf;
    if (d.waist != null) lastWaist = d.waist;
    if (d.hip != null) lastHip = d.hip;
    d.intake = ms.length ? ms.reduce((s, m) => s + (num(m.kcal) || 0), 0) : null;
    d.protein = ms.length ? ms.reduce((s, m) => s + (num(m.protein_g) || 0), 0) : null;
    d.carbs = ms.length ? ms.reduce((s, m) => s + (num(m.carbs_g) || 0), 0) : null;
    d.fat = ms.length ? ms.reduce((s, m) => s + (num(m.fat_g) || 0), 0) : null;
    d.exKcal = as.reduce((s, a) => s + (num(a.kcal) || 0), 0);
    d.exMin = as.reduce((s, a) => s + (num(a.duration_min) || 0), 0);
    days.push(d);
    // 7-day trailing mean of available weigh-ins
    const win = days.slice(-7).map(x => x.weight).filter(v => v != null);
    d.wTrend = win.length ? win.reduce((a, v) => a + v, 0) / win.length : lastTrend;
    lastTrend = d.wTrend;
    d.bfCarry = lastBF; d.waistCarry = lastWaist; d.hipCarry = lastHip;
    const age = Sci.ageAt(date);
    d.bmrMifflin = Sci.mifflin(P.sex, d.wTrend, H, age);
    d.bmrKatch = Sci.katch(d.wTrend, lastBF);
    d.bmr = P.bmr_eq === 'katch' && d.bmrKatch != null ? d.bmrKatch : d.bmrMifflin;
    d.bmrEq = P.bmr_eq === 'katch' && d.bmrKatch != null ? 'Katch-McArdle' : 'Mifflin-St Jeor';
    d.tdee = d.bmr != null ? d.bmr * pal : null;
    d.out = d.tdee != null ? d.tdee + d.exKcal : null;
    d.net = d.intake != null && d.out != null ? d.intake - d.out : null;
    d.bmi = Sci.bmi(d.wTrend, H);
  }
  days.forEach((d, i) => {
    const w = days.slice(Math.max(0, i - 6), i + 1).map(x => x.net).filter(v => v != null);
    d.netMA = w.length ? w.reduce((a, v) => a + v, 0) / w.length : null;
  });
  return days;
}

/* Adaptive (observed) TDEE: mean logged intake − (weight slope × 7700) over the last 28 complete days. */
function adaptiveTDEE(days) {
  const end = days.length - 1; // exclude today (incomplete)
  const win = days.slice(Math.max(0, end - 28), end);
  if (win.length < 14) return { ok: false, why: 'needs at least 14 complete days of history' };
  const logged = win.filter(d => d.intake != null);
  const weighs = win.map((d, i) => d.weight != null ? [i, d.weight] : null).filter(Boolean);
  if (logged.length < 14) return { ok: false, why: `needs ≥ 14 days with meals logged in the last 28 (have ${logged.length})` };
  if (weighs.length < 8 || weighs[weighs.length - 1][0] - weighs[0][0] < 13) return { ok: false, why: `needs ≥ 8 weigh-ins spread over ≥ 14 days (have ${weighs.length})` };
  const meanIn = logged.reduce((a, d) => a + d.intake, 0) / logged.length;
  const slope = Sci.slope(weighs); // kg/day
  const tdee = meanIn - slope * KCAL_PER_KG;
  const formula = win.filter(d => d.out != null);
  const fMean = formula.length ? formula.reduce((a, d) => a + d.out, 0) / formula.length : null;
  return { ok: true, tdee, meanIn, slopeWk: slope * 7, nIntake: logged.length, nWeigh: weighs.length, nDays: win.length, formulaMean: fMean };
}

/* ---------- navigation ---------- */
function show(view) {
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  $$('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  S.view = view; window.scrollTo(0, 0); render();
}

function render() {
  const days = buildDays();
  S.days = days;
  $('#todayLabel').textContent = longDate(todayISO());
  if (S.view === 'home') renderHome(days);
  if (S.view === 'log') { renderDayEntries(); renderRecents(); }
  if (S.view === 'charts') renderCharts(days);
  if (S.view === 'history') renderHistory();
  if (S.view === 'settings') renderSettings();
}

/* ---------- home ---------- */
const tile = (k, v, s = '', badge = null) => `<div class="tile"><div class="k">${k}</div><div class="v">${v}</div>${badge ? `<div class="s"><span class="badge ${badge[1]}">${esc(badge[0])}</span></div>` : ''}${s ? `<div class="s">${s}</div>` : ''}</div>`;

function renderHome(days) {
  const P = S.profile, H = num(P.height_cm);
  $('#profileHint').hidden = !!(P.sex && P.birthdate && H);
  const t = days[days.length - 1];
  const lastW = [...days].reverse().find(d => d.weight != null);
  const wk = days.length > 7 ? days[days.length - 8] : null;
  const dW = t.wTrend != null && wk && wk.wTrend != null ? t.wTrend - wk.wTrend : null;
  const waist = t.waistCarry, hip = t.hipCarry;
  const whtr = waist && H ? waist / H : null;
  const whr = waist && hip ? waist / hip : null;
  const bf = t.bfCarry;
  const lastBFday = [...days].reverse().find(d => d.bf != null);
  let html = '';
  html += tile('Weight, 7-day trend', t.wTrend != null ? `${fmt(t.wTrend, 1)} <small>kg</small>` : '–',
    `${lastW ? `last weigh-in ${fmt(lastW.weight, 1)} kg (${shortDate(lastW.date)})` : 'no weigh-ins yet'}${dW != null ? `<br>${sgn(dW, 2)} kg vs 7 days ago` : ''}${num(P.target_kg) && t.wTrend ? `<br>${fmt(t.wTrend - P.target_kg, 1)} kg to target` : ''}`);
  html += tile('BMI (trend mass)', t.bmi != null ? fmt(t.bmi, 1) : '–', H ? '' : 'set height', Sci.bmiClass(t.bmi));
  html += tile('Waist-to-height ratio', whtr != null ? fmt(whtr, 2) : '–', waist ? `waist ${fmt(waist, 1)} cm` : 'log waist', Sci.whtrClass(whtr));
  html += tile('Waist circumference', waist != null ? `${fmt(waist, 1)} <small>cm</small>` : '–', '', Sci.waistClass(waist));
  html += tile('Body fat', bf != null ? `${fmt(bf, 1)} <small>%</small>` : '–',
    bf != null && t.wTrend ? `LBM ${fmt(t.wTrend * (1 - bf / 100), 1)} kg · FM ${fmt(t.wTrend * bf / 100, 1)} kg<br>${lastBFday && lastBFday.bfMeasured == null ? 'US Navy estimate' : 'measured'}` : 'log neck + waist (+ hip)');
  html += tile('Waist-to-hip ratio', whr != null ? fmt(whr, 2) : '–', hip ? '' : 'log hip', Sci.whrClass(whr));
  $('#bodyTiles').innerHTML = html;

  // energy
  $('#homeDate').textContent = 'today';
  const ad = adaptiveTDEE(days);
  const rate = num(P.goal_rate) ?? 0;
  const goalAdj = rate * KCAL_PER_KG / 7;
  let target = null, targetSrc = '';
  if (ad.ok) { target = ad.tdee + goalAdj; targetSrc = 'adaptive TDEE'; }
  else if (t.tdee != null) { target = t.tdee + t.exKcal + goalAdj; targetSrc = 'formula TDEE + today\'s exercise'; }
  const proteinRefMass = t.wTrend && H ? (t.bmi >= 30 ? 25 * (H / 100) ** 2 : t.wTrend) : null;
  const protT = proteinRefMass ? (num(P.protein_gkg) || 1.6) * proteinRefMass : null;
  let e = '';
  e += tile('Intake', t.intake != null ? `${fmt(t.intake)} <small>kcal</small>` : '0 <small>kcal</small>',
    target != null ? `target ${fmt(target)} kcal (${targetSrc}, goal ${sgn(rate, 2)} kg/wk)` : 'set profile for a target',
    target != null && t.intake != null ? (t.intake <= target ? ['within target', 'good'] : ['above target', 'warn']) : null);
  e += tile('Energy out', t.out != null ? `${fmt(t.out)} <small>kcal</small>` : '–',
    t.bmr != null ? `BMR ${fmt(t.bmr)} (${t.bmrEq})<br>× PAL ${fmt(num(P.pal) || 1.2, 2)} = ${fmt(t.tdee)} + exercise ${fmt(t.exKcal)}` : 'set profile');
  e += tile('Net balance', t.net != null ? `${sgn(t.net)} <small>kcal</small>` : '–', t.net != null ? `≈ ${sgn(t.net / KCAL_PER_KG * 1000)} g body mass` : 'log meals');
  const pct = (g, f) => t.intake ? g * f / t.intake * 100 : null;
  e += tile('Protein', t.protein != null ? `${fmt(t.protein)} <small>g</small>` : '0 <small>g</small>',
    protT ? `target ${fmt(protT)} g (${fmt(num(P.protein_gkg) || 1.6, 1)} g/kg${t.bmi >= 30 ? ' of mass at BMI 25' : ''})` : '',
    protT && t.protein != null ? (t.protein >= protT * 0.9 ? ['on target', 'good'] : ['below target', 'warn']) : null);
  e += tile('Macro split (% energy)', t.intake ? `${fmt(pct(t.protein, 4))}/${fmt(pct(t.carbs, 4))}/${fmt(pct(t.fat, 9))}` : '–',
    'P / C / F. AMDR: 10–35 / 45–65 / 20–35');
  e += tile('Adaptive TDEE', ad.ok ? `${fmt(ad.tdee)} <small>kcal</small>` : '–',
    ad.ok ? `from ${ad.nIntake} logged days, ${ad.nWeigh} weigh-ins: intake ${fmt(ad.meanIn)}, trend ${sgn(ad.slopeWk, 2)} kg/wk${ad.formulaMean ? `<br>formula estimate ${fmt(ad.formulaMean)}` : ''}` : ad.why);
  $('#energyTiles').innerHTML = e;
  if (target != null && t.bmr != null && target < t.bmr) $('#energyTiles').insertAdjacentHTML('beforeend', `<div class="tile" style="grid-column:1/-1"><span class="badge bad">Target is below your BMR</span><div class="s">A gentler goal rate is advisable; intakes below BMR for long periods risk lean-mass loss and micronutrient shortfall.</div></div>`);

  // week
  const last7 = days.slice(-7);
  const logged = last7.filter(d => d.intake != null);
  const avg = (arr, k) => arr.length ? arr.reduce((a, d) => a + d[k], 0) / arr.length : null;
  const nets = last7.filter(d => d.net != null);
  let w = '';
  w += tile('Mean intake', logged.length ? `${fmt(avg(logged, 'intake'))} <small>kcal/d</small>` : '–', `${logged.length} of 7 days logged`);
  w += tile('Mean net', nets.length ? `${sgn(avg(nets, 'net'))} <small>kcal/d</small>` : '–', nets.length ? `Σ ${sgn(nets.reduce((a, d) => a + d.net, 0))} kcal ≈ ${sgn(nets.reduce((a, d) => a + d.net, 0) / KCAL_PER_KG, 2)} kg` : '');
  w += tile('Exercise', `${fmt(last7.reduce((a, d) => a + d.exMin, 0))} <small>min</small>`, `${fmt(last7.reduce((a, d) => a + d.exKcal, 0))} kcal net. WHO: 150–300 min/wk moderate`);
  w += tile('Mean protein', logged.length ? `${fmt(avg(logged, 'protein'))} <small>g/d</small>` : '–', t.wTrend && logged.length ? `${fmt(avg(logged, 'protein') / t.wTrend, 2)} g/kg` : '');
  $('#weekTiles').innerHTML = w;

  const d30 = days.slice(-30);
  drawChart($('#homeWeightChart'), d30, [
    { name: 'Weigh-in', type: 'dot', key: 'weight', color: 'var(--s1)', unit: 'kg', d: 1 },
    { name: '7-day trend', type: 'line', key: 'wTrend', color: 'var(--s1)', unit: 'kg', d: 1 }
  ], { refs: num(P.target_kg) ? [{ y: num(P.target_kg), label: 'target' }] : [], refsInDomain: false, height: 170 });
}

/* ---------- log ---------- */
function setForm(name) {
  S.form = name;
  $$('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.form === name));
  $$('#view-log .form').forEach(f => f.classList.toggle('active', f.id === 'form-' + name));
  renderDayEntries();
}
const logDate = () => $(`#form-${S.form} [name=date]`).value || todayISO();

function fillBodyForm() {
  const f = $('#form-body'), b = S.body.find(x => x.date === f.date.value);
  ['weight_kg', 'waist_cm', 'neck_cm', 'hip_cm', 'bodyfat_pct', 'note'].forEach(k => {
    f[k].value = b && b[k] != null ? b[k] : '';
    if (k === 'note') return;
    const last = [...S.body].reverse().find(x => x[k] != null && x.date <= f.date.value);
    f[k].placeholder = last ? `last ${fmt(last[k], 1)}` : '';
  });
}
const lastVal = k => { const r = [...S.body].reverse().find(x => x[k] != null); return r ? r[k] : null; };
function guessMeal() { const h = new Date().getHours(); return h < 10 ? 'Breakfast' : h < 15 ? 'Lunch' : h < 18 ? 'Snack' : 'Dinner'; }
function renderRecents() {
  // most frequent foods in the last 60 days, with their latest values
  const since = addDays(todayISO(), -60), cnt = new Map();
  [...S.meals].sort((a, b) => a.date.localeCompare(b.date)).forEach(m => {
    if (m.date < since) return; const k = m.label.toLowerCase(); const e = cnt.get(k) || { n: 0 }; cnt.set(k, { n: e.n + 1, m });
  });
  const foods = [...cnt.values()].sort((a, b) => b.n - a.n).slice(0, 10);
  const rf = $('#recentFoods'); rf.dataset.title = 'Tap to add:';
  rf.innerHTML = foods.map(({ m }) => `<button type="button" class="qchip" data-food="${esc(m.label)}">${esc(m.label)}<small>${fmt(m.kcal)}</small></button>`).join('');
  const ac = new Map();
  [...S.acts].sort((a, b) => a.date.localeCompare(b.date)).forEach(a => { const k = a.label.toLowerCase(); const e = ac.get(k) || { n: 0 }; ac.set(k, { n: e.n + 1, a }); });
  const acts = [...ac.values()].sort((a, b) => b.n - a.n).slice(0, 8);
  const ra = $('#recentActs'); ra.dataset.title = 'Recent:';
  ra.innerHTML = acts.map(({ a }) => `<button type="button" class="qchip" data-act="${esc(a.label)}">${esc(a.label)}<small>${a.duration_min ? fmt(a.duration_min) + ' min' : ''}</small></button>`).join('');
}

function renderDayEntries() {
  const date = logDate();
  $('#logDateLabel').textContent = longDate(date);
  $('#dayEntries').innerHTML = dayHTML(date, true) || '<div class="empty">Nothing logged on this date yet.</div>';
}

function dayHTML(date, flat) {
  const b = S.body.find(x => x.date === date);
  const ms = S.meals.filter(m => m.date === date);
  const as = S.acts.filter(a => a.date === date);
  if (!b && !ms.length && !as.length) return '';
  const rows = [];
  if (b) {
    const parts = [];
    if (b.weight_kg != null) parts.push(`${fmt(b.weight_kg, 1)} kg`);
    if (b.waist_cm != null) parts.push(`waist ${fmt(b.waist_cm, 1)}`);
    if (b.neck_cm != null) parts.push(`neck ${fmt(b.neck_cm, 1)}`);
    if (b.hip_cm != null) parts.push(`hip ${fmt(b.hip_cm, 1)}`);
    if (b.bodyfat_pct != null) parts.push(`BF ${fmt(b.bodyfat_pct, 1)} %`);
    rows.push({ tag: 'Body', t: parts.join(' · ') || '–', d: b.note || '', n: '', del: `body|${b.date}` });
  }
  ms.forEach(m => rows.push({ tag: m.category, t: m.label, d: [m.protein_g != null ? `P ${fmt(m.protein_g)}` : '', m.carbs_g != null ? `C ${fmt(m.carbs_g)}` : '', m.fat_g != null ? `F ${fmt(m.fat_g)}` : ''].filter(Boolean).join(' · '), n: `${fmt(m.kcal)} kcal`, del: `meals|${m.id}` }));
  as.forEach(a => rows.push({ tag: 'Activity', t: a.label, d: [a.duration_min ? `${fmt(a.duration_min)} min` : '', a.met ? `MET ${fmt(a.met, 1)}` : ''].filter(Boolean).join(' · '), n: `−${fmt(a.kcal)} kcal`, del: `activities|${a.id}` }));
  if (flat) return rows.map(r => `<div class="item"><div class="main"><div class="t">${esc(r.t)}</div><div class="d">${esc(r.tag)}${r.d ? ' · ' + esc(r.d) : ''}</div></div><div class="n">${r.n}</div><button class="del" aria-label="Delete" data-del="${esc(r.del)}">×</button></div>`).join('');
  const intake = ms.reduce((a, m) => a + (num(m.kcal) || 0), 0), ex = as.reduce((a, x) => a + (num(x.kcal) || 0), 0);
  return `<div class="day"><h3>${longDate(date)}<span>${ms.length ? `in ${fmt(intake)}` : ''}${as.length ? ` · ex ${fmt(ex)}` : ''}</span></h3>` +
    rows.map(r => `<div class="line"><span class="tag">${esc(r.tag)}</span><span class="main">${esc(r.t)}${r.d ? ` <span class="muted">${esc(r.d)}</span>` : ''}</span><span class="n">${r.n}</span><button class="del" aria-label="Delete" data-del="${esc(r.del)}">×</button></div>`).join('') + '</div>';
}

/* ---------- history ---------- */
function renderHistory() {
  const dates = [...new Set([...S.body.map(b => b.date), ...S.meals.map(m => m.date), ...S.acts.map(a => a.date)])].sort().reverse();
  const shown = dates.slice(0, S.histDays);
  $('#historyList').innerHTML = shown.length ? shown.map(d => dayHTML(d, false)).join('') : '<div class="empty">No entries yet. Use the Log tab.</div>';
  $('#moreHistory').hidden = dates.length <= S.histDays;
}

/* ---------- charts ---------- */
function renderCharts(days) {
  const r = S.range;
  let ds = r ? days.slice(-r) : days;
  if (r && ds.length < r) { // pad left so the window is the full range
    const pad = []; for (let i = r - ds.length; i > 0; i--) pad.push({ date: addDays(ds[0].date, -i) });
    ds = pad.concat(ds);
  }
  const P = S.profile;
  drawChart($('#chWeight'), ds, [
    { name: 'Weigh-in', type: 'dot', key: 'weight', color: 'var(--s1)', unit: 'kg', d: 1 },
    { name: '7-day trend', type: 'line', key: 'wTrend', color: 'var(--s1)', unit: 'kg', d: 1 }
  ], { refs: num(P.target_kg) ? [{ y: num(P.target_kg), label: 'target' }] : [], refsInDomain: false });
  const wc = S.profile.sex === 'male' ? 90 : S.profile.sex === 'female' ? 80 : null;
  drawChart($('#chWaist'), ds, [
    { name: 'Waist', type: 'dotline', key: 'waist', color: 'var(--s1)', unit: 'cm', d: 1 },
    { name: 'Hip', type: 'dotline', key: 'hip', color: 'var(--s2)', unit: 'cm', d: 1 }
  ], { refs: wc ? [{ y: wc, label: `IDF ${wc}` }] : [], hideEmpty: true });
  drawChart($('#chBF'), ds, [
    { name: 'Body fat', type: 'dotline', key: 'bf', color: 'var(--s1)', unit: '%', d: 1 }
  ], {});
  drawChart($('#chEnergy'), ds, [
    { name: 'Intake', type: 'bar', key: 'intake', color: 'var(--s1)', unit: 'kcal' },
    { name: 'Energy out', type: 'line', key: 'out', color: 'var(--s2)', unit: 'kcal' }
  ], { zero: true });
  drawChart($('#chNet'), ds, [
    { name: 'Net', legend: 'Deficit', type: 'netbar', key: 'net', color: 'var(--neg)', colorPos: 'var(--pos)', unit: 'kcal', signed: true },
    { name: '7-day mean', type: 'line', key: 'netMA', color: 'var(--text-2)', unit: 'kcal', signed: true }
  ], { zero: true });
  const nets = ds.filter(d => d.net != null && d.date !== todayISO());
  const sum = nets.reduce((a, d) => a + d.net, 0);
  const wTr = ds.filter(d => d.wTrend != null);
  const obs = wTr.length > 1 ? wTr[wTr.length - 1].wTrend - wTr[0].wTrend : null;
  $('#netSummary').textContent = nets.length ? `Σ net over ${nets.length} logged days: ${sgn(sum)} kcal → predicted ${sgn(sum / KCAL_PER_KG, 2)} kg.${obs != null ? ` Observed trend change: ${sgn(obs, 2)} kg.` : ''} Today is excluded from Σ until the day is complete.` : 'Log meals and set your profile to see the balance.';
  drawChart($('#chAct'), ds, [{ name: 'Exercise', type: 'bar', key: 'exKcal', color: 'var(--s3)', unit: 'kcal', zeroAsNull: true }], { zero: true, extraTip: d => d.exMin ? [['Minutes', fmt(d.exMin)]] : [] });
  const cuts = Sci.bmiCuts();
  drawChart($('#chBmi'), ds, [{ name: 'BMI', type: 'line', key: 'bmi', color: 'var(--s1)', unit: '', d: 1 }],
    { refs: cuts.map(c => ({ y: c, label: String(c) })), refsInDomain: false });
}

function niceTicks(min, max, count = 4) {
  if (min === max) { min -= 1; max += 1; }
  const raw = (max - min) / count, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step, ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return { lo, hi, ticks, step };
}

function drawChart(el, days, series, opt = {}) {
  const val = (d, s) => { const v = d[s.key]; return v == null || (s.zeroAsNull && v === 0) ? null : v; };
  const all = []; series.forEach(s => days.forEach(d => { const v = val(d, s); if (v != null) all.push(v); }));
  if (!all.length) { el.innerHTML = '<div class="nodata">No data in this period yet.</div>'; return; }
  const refs = opt.refs || [];
  let min = Math.min(...all), max = Math.max(...all);
  if (opt.refsInDomain === false) {
    // only include reference lines that are near the data
    refs.forEach(r => { if (r.y >= min - (max - min + 2) * 0.6 && r.y <= max + (max - min + 2) * 0.6) { min = Math.min(min, r.y); max = Math.max(max, r.y); } });
  } else refs.forEach(r => { min = Math.min(min, r.y); max = Math.max(max, r.y); });
  if (opt.zero) { min = Math.min(0, min); max = Math.max(0, max); }
  const pad = (max - min) * 0.06 || 1;
  const { lo, hi, ticks } = niceTicks(opt.zero && min >= 0 ? 0 : min - pad, opt.zero && max <= 0 ? 0 : max + pad, 4);
  const W = Math.max(260, el.clientWidth || 320), Hh = opt.height || 200;
  const L = 40, R = 8, T = 8, B = 22, pw = W - L - R, ph = Hh - T - B, n = days.length, step = pw / n;
  const X = i => L + (i + 0.5) * step, Y = v => T + (hi - v) / (hi - lo) * ph;
  let svg = `<svg viewBox="0 0 ${W} ${Hh}" height="${Hh}" role="img" aria-label="${esc(series.map(s => s.name).join(', '))} chart"><g class="axis">`;
  ticks.forEach(t => { svg += `<line class="gridline" x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${fmt(t, Math.abs(ticks[1] - ticks[0]) < 1 ? 1 : 0)}</text>`; });
  const nx = Math.min(5, n), seen = new Set();
  for (let k = 0; k < nx; k++) { const i = Math.round(k * (n - 1) / Math.max(1, nx - 1)); if (seen.has(i)) continue; seen.add(i); svg += `<text x="${X(i)}" y="${Hh - 5}" text-anchor="${k === 0 ? 'start' : k === nx - 1 ? 'end' : 'middle'}">${shortDate(days[i].date)}</text>`; }
  svg += '</g>';
  if (lo < 0 && hi > 0) svg += `<line class="baseline" x1="${L}" x2="${W - R}" y1="${Y(0)}" y2="${Y(0)}"/>`;
  else svg += `<line class="baseline" x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}"/>`;
  refs.forEach(r => { if (r.y < lo || r.y > hi) return; svg += `<line x1="${L}" x2="${W - R}" y1="${Y(r.y)}" y2="${Y(r.y)}" stroke="var(--ref)" stroke-width="1.5" stroke-dasharray="5 4"/><text x="${W - R - 2}" y="${Y(r.y) - 4}" text-anchor="end" font-size="10.5" fill="var(--text-2)">${esc(r.label)}</text>`; });
  const bw = Math.max(1, Math.min(18, step * 0.72)), rr = Math.min(3, bw / 2);
  const dotR = n > 120 ? 2.5 : 3.5;
  series.forEach(s => {
    if (s.type === 'bar' || s.type === 'netbar') {
      const y0 = Y(Math.max(lo, Math.min(0, hi)));
      days.forEach((d, i) => {
        const v = val(d, s); if (v == null) return;
        const y = Y(v), top = Math.min(y, y0), h = Math.max(1, Math.abs(y - y0));
        const c = s.type === 'netbar' && v > 0 ? s.colorPos : s.color;
        svg += `<rect x="${X(i) - bw / 2}" y="${top}" width="${bw}" height="${h}" rx="${rr}" fill="${c}"/>`;
      });
    }
  });
  series.forEach(s => {
    if (s.type === 'line' || s.type === 'dotline') {
      let p = ''; days.forEach((d, i) => { const v = val(d, s); if (v == null) return; p += (p ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); });
      if (p) svg += `<path d="${p}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${s.type === 'dotline' ? ' opacity=".55"' : ''}/>`;
    }
    if (s.type === 'dot' || s.type === 'dotline') days.forEach((d, i) => { const v = val(d, s); if (v == null) return; svg += `<circle cx="${X(i)}" cy="${Y(v)}" r="${dotR}" fill="${s.color}" stroke="var(--surface)" stroke-width="1.5"${s.type === 'dot' ? ' fill-opacity=".45"' : ''}/>`; });
  });
  svg += `<line class="xhair" id="xh" x1="0" x2="0" y1="${T}" y2="${T + ph}" visibility="hidden"/><rect x="${L}" y="${T}" width="${pw}" height="${ph}" fill="transparent" class="hit"/></svg>`;
  const legend = series.length > 1 || refs.length ? `<div class="legend">${series.map(s => `<span><i class="${s.type === 'bar' || s.type === 'netbar' ? 'bar' : s.type === 'dot' ? 'dot' : ''}" style="background:${s.color}"></i>${esc(s.legend || s.name)}</span>`).join('')}${series.some(s => s.type === 'netbar') ? `<span><i class="bar" style="background:var(--pos)"></i>Surplus</span>` : ''}${refs.length ? `<span><i class="dash" style="border-color:var(--ref)"></i>Reference</span>` : ''}</div>` : '';
  el.innerHTML = legend + `<div style="position:relative">${svg}<div class="tip"></div></div>`;
  const box = el.lastElementChild, svgEl = box.querySelector('svg'), tip = box.querySelector('.tip'), xh = svgEl.querySelector('#xh');
  const move = ev => {
    const rect = svgEl.getBoundingClientRect(), sx = (ev.clientX - rect.left) * (W / rect.width);
    const i = Math.max(0, Math.min(n - 1, Math.floor((sx - L) / step))), d = days[i];
    xh.setAttribute('x1', X(i)); xh.setAttribute('x2', X(i)); xh.setAttribute('visibility', 'visible');
    const rows = series.map(s => { const v = val(d, s); return [s.name, v == null ? '–' : (s.signed ? sgn(v, s.d || 0) : fmt(v, s.d || 0)) + (s.unit ? ' ' + s.unit : '')]; }).concat(opt.extraTip ? opt.extraTip(d) : []);
    tip.innerHTML = `<b>${longDate(d.date)}</b>` + rows.map(r => `<div class="r"><span>${esc(r[0])}</span><span>${esc(r[1])}</span></div>`).join('');
    tip.style.display = 'block';
    const px = X(i) * rect.width / W, tw = tip.offsetWidth;
    tip.style.left = Math.max(0, Math.min(rect.width - tw, px + 12 + tw > rect.width ? px - tw - 12 : px + 12)) + 'px';
  };
  const hide = () => { tip.style.display = 'none'; xh.setAttribute('visibility', 'hidden'); };
  svgEl.addEventListener('pointermove', move); svgEl.addEventListener('pointerdown', move); svgEl.addEventListener('pointerleave', hide);
}

/* ---------- settings ---------- */
function renderSettings() {
  const f = $('#form-profile'), P = S.profile;
  Object.keys(DEFAULT_PROFILE).forEach(k => { if (f[k]) f[k].value = P[k] ?? ''; });
  f.pal.value = String(num(P.pal) || 1.2);
  $('#lastBackup').textContent = S.lastBackup ? `Last export: ${new Date(S.lastBackup).toLocaleString()}` : 'No export made yet.';
  if (navigator.storage && navigator.storage.persisted) navigator.storage.persisted().then(p => { $('#storageStatus').textContent = p ? 'Storage is marked persistent: the browser will not evict it automatically.' : 'Storage is not yet marked persistent. Installing the app to the home screen usually fixes this.'; });
  $('#versionLabel').textContent = `FitTrack v${APP_VERSION}. ${S.body.length} body records, ${S.meals.length} meals, ${S.acts.length} activities.`;
}

const METHODS = `
<ul class="formulas">
<li><b>BMR, Mifflin-St Jeor</b> (default; best-validated predictive equation for healthy and obese adults, ±10 % for ~70–80 % of people): male 10·m + 6.25·h − 5·age + 5; female 10·m + 6.25·h − 5·age − 161. m = 7-day trend mass (kg), h in cm. <i>Mifflin MD et al., Am J Clin Nutr 1990;51:241–7. Frankenfield D et al., J Am Diet Assoc 2005;105:775–89.</i></li>
<li><b>BMR, Katch-McArdle</b>: 370 + 21.6·LBM, LBM = m·(1 − BF/100). Preferred when body fat is known, especially for lean or muscular people. <i>McArdle WD, Katch FI, Katch VL. Exercise Physiology.</i></li>
<li><b>TDEE</b> = BMR × PAL (excluding deliberate exercise) + logged exercise. PAL bands per <i>FAO/WHO/UNU, Human Energy Requirements, 2004</i>.</li>
<li><b>Exercise energy</b> = (MET − 1) × m × t(h). 1 MET ≈ 1 kcal·kg⁻¹·h⁻¹; the resting MET is subtracted because it is already in BMR × PAL (net, not gross, cost). MET values: <i>Ainsworth BE et al., Med Sci Sports Exerc 2011;43:1575–81; Herrmann SD et al., 2024 Adult Compendium, J Sport Health Sci 2024;13:6–12.</i></li>
<li><b>Adaptive TDEE</b> = mean logged intake − (OLS slope of weigh-ins, kg/d) × 7700, over the last 28 complete days. This back-calculates real expenditure from the energy-balance identity and absorbs errors in BMR, PAL and exercise estimates. It is only as good as intake logging; under-reporting is common. <i>Hall KD et al., Lancet 2011;378:826–37 (energy balance); Wishnofsky M, Am J Clin Nutr 1958;6:542–6 (7700 kcal/kg).</i></li>
<li><b>Calorie target</b> = TDEE (adaptive if available, else formula + today's exercise) + goal rate × 7700 / 7. Note: real weight loss slows over time because expenditure adapts; the adaptive TDEE tracks this.</li>
<li><b>Protein target</b> = g/kg × trend mass (mass at BMI 25 if BMI ≥ 30). RDA 0.8 g/kg; 1.2–1.6 g/kg to preserve lean mass in deficit; up to 2.0 with resistance training. <i>IOM DRI 2005; Jäger R et al., ISSN position stand, J Int Soc Sports Nutr 2017;14:20; Morton RW et al., Br J Sports Med 2018;52:376–84.</i></li>
<li><b>Macro AMDR</b> (% energy, 4/4/9 kcal/g): protein 10–35, carbohydrate 45–65, fat 20–35. <i>IOM, Dietary Reference Intakes for Energy and Macronutrients, 2005.</i></li>
<li><b>BMI</b> = m / h(m)². Asian action points 23 and 27.5: <i>WHO Expert Consultation, Lancet 2004;363:157–63.</i> Asia-Pacific 23/25: <i>WHO WPRO/IASO/IOTF 2000.</i> International 25/30: <i>WHO TRS 894, 2000.</i></li>
<li><b>Waist-to-height ratio</b>: ≥ 0.5 increased, ≥ 0.6 high cardiometabolic risk ("keep your waist to less than half your height"). Valid across sexes and ethnic groups. <i>Ashwell M, Gunn P, Gibson S, Obes Rev 2012;13:275–86; Ashwell M, Gibson S, BMJ Open 2016;6:e010159.</i></li>
<li><b>Waist circumference</b>, South/Southeast Asian cut-offs: men ≥ 90 cm, women ≥ 80 cm. <i>IDF Consensus on the Metabolic Syndrome, 2006.</i></li>
<li><b>Waist-to-hip ratio</b>: men ≥ 0.90, women ≥ 0.85 substantially increased risk. <i>WHO, Waist Circumference and Waist–Hip Ratio, Expert Consultation 2008.</i></li>
<li><b>Body fat, US Navy method</b> (cm): men 495 / (1.0324 − 0.19077·log₁₀(waist − neck) + 0.15456·log₁₀(h)) − 450; women 495 / (1.29579 − 0.35004·log₁₀(waist + hip − neck) + 0.22100·log₁₀(h)) − 450. SEE ≈ 3–4 % BF vs hydrodensitometry; use for trend, not absolute. <i>Hodgdon JA, Beckett MB, Naval Health Research Center Rep. 84-11/84-29, 1984.</i></li>
<li><b>Trend mass</b>: trailing 7-day mean of available weigh-ins. Day-to-day scatter of 0.5–1.5 kg is mostly water and gut content, not tissue.</li>
<li><b>Physical activity guideline</b>: 150–300 min/wk moderate or 75–150 min/wk vigorous, plus muscle-strengthening ≥ 2 d/wk. <i>WHO Guidelines on Physical Activity and Sedentary Behaviour, 2020.</i></li>
</ul>`;

/* ---------- CSV ---------- */
const CSV_COLS = ['type', 'date', 'id', 'label', 'category', 'kcal', 'protein_g', 'carbs_g', 'fat_g', 'met', 'duration_min', 'weight_kg', 'waist_cm', 'neck_cm', 'hip_cm', 'bodyfat_pct', 'note'];
const csvCell = v => { if (v == null) return ''; const s = String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function toCSV() {
  const rows = [CSV_COLS.join(',')];
  const push = o => rows.push(CSV_COLS.map(c => csvCell(o[c])).join(','));
  Object.entries(S.profile).forEach(([k, v]) => push({ type: 'profile', label: k, note: v }));
  S.body.forEach(b => push({ type: 'body', ...b }));
  [...S.meals].sort((a, b) => a.date.localeCompare(b.date)).forEach(m => push({ type: 'meal', ...m }));
  [...S.acts].sort((a, b) => a.date.localeCompare(b.date)).forEach(a => push({ type: 'activity', ...a }));
  return rows.join('\r\n');
}
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift().map(h => h.trim());
  return rows.filter(r => r.some(x => x !== '')).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}
const NUM_FIELDS = ['kcal', 'protein_g', 'carbs_g', 'fat_g', 'met', 'duration_min', 'weight_kg', 'waist_cm', 'neck_cm', 'hip_cm', 'bodyfat_pct'];
function clean(o, keys) { const r = {}; keys.forEach(k => { const v = o[k]; r[k] = NUM_FIELDS.includes(k) ? num(v) : (v === '' ? null : v); }); return r; }
async function importCSV(text) {
  const recs = parseCSV(text);
  const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  const body = [], meals = [], acts = []; const prof = {};
  recs.forEach(r => {
    if (r.type === 'profile' && r.label in DEFAULT_PROFILE) prof[r.label] = ['height_cm', 'target_kg', 'pal', 'goal_rate', 'protein_gkg'].includes(r.label) ? num(r.note) : r.note;
    else if (r.type === 'body' && isDate(r.date)) body.push(clean(r, ['date', 'weight_kg', 'waist_cm', 'neck_cm', 'hip_cm', 'bodyfat_pct', 'note']));
    else if (r.type === 'meal' && isDate(r.date)) meals.push({ ...clean(r, ['date', 'label', 'category', 'kcal', 'protein_g', 'carbs_g', 'fat_g']), id: r.id || uid() });
    else if (r.type === 'activity' && isDate(r.date)) acts.push({ ...clean(r, ['date', 'label', 'met', 'duration_min', 'kcal']), id: r.id || uid() });
  });
  if (!body.length && !meals.length && !acts.length && !Object.keys(prof).length) throw new Error('No FitTrack rows found in this file.');
  await DB.putMany('body', body); await DB.putMany('meals', meals); await DB.putMany('activities', acts);
  if (Object.keys(prof).length) await DB.put('settings', { key: 'profile', value: Object.assign({}, S.profile, prof) });
  await loadAll();
  return `Imported ${body.length} body, ${meals.length} meal, ${acts.length} activity records.`;
}
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/* ---------- events ---------- */
async function askPersist() { try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { } }

function wire() {
  $$('.tabbar button').forEach(b => b.addEventListener('click', () => show(b.dataset.view)));
  $$('[data-goto]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); show(a.dataset.goto); }));
  $$('.seg-btn').forEach(b => b.addEventListener('click', () => setForm(b.dataset.form)));
  $$('#view-log [name=date]').forEach(i => { i.value = todayISO(); i.addEventListener('change', () => { if (i.form.id === 'form-body') fillBodyForm(); renderDayEntries(); }); });

  $('#form-body').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    const rec = { date: f.date.value, weight_kg: num(f.weight_kg.value), waist_cm: num(f.waist_cm.value), neck_cm: num(f.neck_cm.value), hip_cm: num(f.hip_cm.value), bodyfat_pct: num(f.bodyfat_pct.value), note: f.note.value.trim() || null };
    if ([rec.weight_kg, rec.waist_cm, rec.neck_cm, rec.hip_cm, rec.bodyfat_pct].every(v => v == null)) return toast('Enter at least one measurement.');
    await DB.put('body', rec); await loadAll(); askPersist(); toast('Body record saved'); render();
  });

  const foodMap = () => { const m = new Map(); [...S.meals].sort((a, b) => a.date.localeCompare(b.date)).forEach(x => m.set(x.label.toLowerCase(), x)); return m; };
  const refreshFoods = () => { renderRecents(); $('#foodList').innerHTML = [...foodMap().values()].reverse().slice(0, 200).map(m => `<option value="${esc(m.label)}">`).join(''); };
  $('#form-meal').label.addEventListener('change', e => {
    const m = foodMap().get(e.target.value.trim().toLowerCase()); if (!m) return; const f = e.target.form;
    ['kcal', 'protein_g', 'carbs_g', 'fat_g'].forEach(k => f[k].value = m[k] ?? '');
  });
  $('#form-meal').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    const rec = { id: uid(), date: f.date.value, category: f.category.value, label: f.label.value.trim(), kcal: num(f.kcal.value), protein_g: num(f.protein_g.value), carbs_g: num(f.carbs_g.value), fat_g: num(f.fat_g.value) };
    const macroK = (rec.protein_g || 0) * 4 + (rec.carbs_g || 0) * 4 + (rec.fat_g || 0) * 9;
    await DB.put('meals', rec); await loadAll(); askPersist();
    ['label', 'kcal', 'protein_g', 'carbs_g', 'fat_g'].forEach(k => f[k].value = '');
    refreshFoods();
    toast(macroK && rec.kcal && Math.abs(macroK - rec.kcal) / rec.kcal > 0.2 ? `Saved. Note: macros give ${fmt(macroK)} kcal (4/4/9), >20 % off the kcal entered.` : 'Meal added');
    render();
  });

  const sel = $('#actPreset');
  sel.innerHTML += MET_PRESETS.map(([n, m], i) => `<option value="${i}">${esc(n)} (MET ${m})</option>`).join('');
  sel.addEventListener('change', () => { const p = MET_PRESETS[sel.value]; if (!p) return; const f = $('#form-activity'); f.label.value = p[0]; f.met.value = p[1]; estimate(true); });
  const estimate = quiet => {
    const f = $('#form-activity'), met = num(f.met.value), min = num(f.duration_min.value);
    const t = (S.days || buildDays()).slice(-1)[0], kg = t && t.wTrend;
    if (!met || !min) { if (!quiet) toast('Enter MET and minutes first.'); return; }
    if (!kg) { if (!quiet) toast('Log your weight first.'); return; }
    f.kcal.value = Math.round(Math.max(0, met - 1) * kg * min / 60);
  };
  $('#estimateBtn').addEventListener('click', () => estimate(false));
  $('#form-activity').duration_min.addEventListener('input', () => estimate(true));
  $('#form-activity').met.addEventListener('input', () => estimate(true));
  $('#form-activity').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    const rec = { id: uid(), date: f.date.value, label: f.label.value.trim(), met: num(f.met.value), duration_min: num(f.duration_min.value), kcal: num(f.kcal.value) };
    await DB.put('activities', rec); await loadAll(); askPersist();
    ['label', 'met', 'duration_min', 'kcal'].forEach(k => f[k].value = ''); sel.value = '';
    toast('Activity added'); render();
  });

  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-del]'); if (!b) return;
    const [store, key] = b.dataset.del.split('|');
    if (!confirm('Delete this entry?')) return;
    await DB.del(store, key); await loadAll(); toast('Deleted');
    if (store === 'body') fillBodyForm();
    render();
  });

  $$('[data-quick]').forEach(b => b.addEventListener('click', () => {
    show('log'); setForm(b.dataset.quick);
    const f = $('#form-' + b.dataset.quick);
    if (b.dataset.quick === 'meal') f.category.value = guessMeal();
    setTimeout(() => (b.dataset.quick === 'body' ? f.weight_kg : f.label).focus(), 50);
  }));
  $$('[data-step]').forEach(b => b.addEventListener('click', () => {
    const i = $('#form-body').weight_kg, base = num(i.value) ?? lastVal('weight_kg') ?? 70;
    i.value = (base + Number(b.dataset.step)).toFixed(1);
  }));
  $('#recentFoods').addEventListener('click', async e => {
    const c = e.target.closest('[data-food]'); if (!c) return;
    const src = [...S.meals].filter(m => m.label === c.dataset.food).sort((a, b) => a.date.localeCompare(b.date)).pop();
    const f = $('#form-meal');
    const rec = { id: uid(), date: f.date.value || todayISO(), category: f.category.value, label: src.label, kcal: src.kcal, protein_g: src.protein_g, carbs_g: src.carbs_g, fat_g: src.fat_g };
    await DB.put('meals', rec); await loadAll(); toast(`Added ${rec.label} (${fmt(rec.kcal)} kcal) as ${rec.category}`); render();
  });
  $('#recentActs').addEventListener('click', e => {
    const c = e.target.closest('[data-act]'); if (!c) return;
    const src = [...S.acts].filter(a => a.label === c.dataset.act).sort((a, b) => a.date.localeCompare(b.date)).pop();
    const f = $('#form-activity'); f.label.value = src.label; f.met.value = src.met ?? ''; f.duration_min.value = src.duration_min ?? ''; f.kcal.value = src.kcal ?? '';
    if (src.met && src.duration_min) estimate(true);
    f.duration_min.focus();
  });
  $('#moreHistory').addEventListener('click', () => { S.histDays += 30; renderHistory(); });
  $$('#rangeChips .chip').forEach(c => c.addEventListener('click', () => { $$('#rangeChips .chip').forEach(x => x.classList.toggle('active', x === c)); S.range = +c.dataset.days; renderCharts(S.days); }));

  $('#form-profile').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target, p = {};
    Object.keys(DEFAULT_PROFILE).forEach(k => { const v = f[k].value; p[k] = ['height_cm', 'target_kg', 'pal', 'goal_rate', 'protein_gkg'].includes(k) ? num(v) : v; });
    if (p.goal_rate == null) p.goal_rate = 0;
    if (p.protein_gkg == null) p.protein_gkg = 1.6;
    S.profile = Object.assign({}, DEFAULT_PROFILE, p);
    await DB.put('settings', { key: 'profile', value: S.profile }); askPersist(); toast('Profile saved'); render();
  });

  $('#exportBtn').addEventListener('click', async () => {
    download(`fittrack-backup-${todayISO()}.csv`, toCSV(), 'text/csv');
    S.lastBackup = new Date().toISOString(); await DB.put('settings', { key: 'lastBackup', value: S.lastBackup }); renderSettings();
  });
  $('#importFile').addEventListener('change', async e => {
    const file = e.target.files[0]; if (!file) return;
    try { toast(await importCSV(await file.text())); render(); refreshFoods(); } catch (err) { toast('Import failed: ' + err.message); }
    e.target.value = '';
  });
  $('#wipeBtn').addEventListener('click', async () => {
    if (!confirm('Delete ALL FitTrack data on this device? Export a CSV first if you want to keep it.')) return;
    await Promise.all(['body', 'meals', 'activities', 'settings'].map(s => DB.clear(s)));
    await loadAll(); toast('All data deleted'); render();
  });

  let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(render, 150); });
  refreshFoods();
}

(async function init() {
  $('#methods').innerHTML = METHODS;
  await DB.open(); await loadAll(); wire(); fillBodyForm();
  $('#form-meal').category.value = guessMeal();
  S.view = 'home'; render();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => { });
})();
