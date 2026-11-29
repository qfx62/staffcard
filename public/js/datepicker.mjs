// StaffCard date picker: pick a year and month, and optionally a day.
// Enhances <input type="month">: the input becomes hidden and keeps the value
// ("2026-02" or "2026-02-20"), so forms and existing code keep working unchanged.
import { fmtMonth } from './shared.mjs';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MIN_YEAR = 2005;
const pad = (n) => String(n).padStart(2, '0');
const now = () => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; };
const icon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
const CHEV_L = icon('<path d="m15 18-6-6 6-6"/>'), CHEV_R = icon('<path d="m9 18 6-6-6-6"/>');
const CAL = icon('<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 10h18"/>');

let pop = null, st = null;

/** Upgrades every not-yet-enhanced month input under `root`. Safe to call repeatedly. */
export function enhanceDateInputs(root = document) {
  root.querySelectorAll('input[type="month"]:not([data-dp])').forEach(enhance);
}

function enhance(input) {
  input.dataset.dp = '1';
  const placeholder = input.dataset.placeholder || 'Select month';
  input.type = 'hidden';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'input dp-trigger';
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = `<span class="dp-label"></span>${CAL}`;
  input.after(btn);

  const sync = () => {
    const v = input.value;
    btn.querySelector('.dp-label').textContent = v ? fmtMonth(v) || v : placeholder;
    btn.classList.toggle('empty', !v);
    btn.disabled = input.disabled;
  };
  // Keep the button in step when code sets .value or .disabled directly.
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  Object.defineProperty(input, 'value', { configurable: true, get() { return desc.get.call(input); }, set(v) { desc.set.call(input, v); sync(); } });
  new MutationObserver(sync).observe(input, { attributes: true, attributeFilter: ['disabled'] });
  sync();
  btn.addEventListener('click', () => (st?.btn === btn ? close() : open(input, btn)));
}

function open(input, btn) {
  close(false);
  const v = input.value || '';
  const t = now();
  st = {
    input, btn,
    year: +v.slice(0, 4) || t.y,
    month: +v.slice(5, 7) || t.m,
    view: v ? 'days' : 'months',
  };
  st.yearPage = st.year - ((st.year - MIN_YEAR) % 12);
  pop = document.createElement('div');
  pop.className = 'dp-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Choose a date');
  document.body.append(pop);
  btn.setAttribute('aria-expanded', 'true');
  render(true);
  place();
  requestAnimationFrame(() => pop?.classList.add('show'));
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', onKey, true);
    addEventListener('resize', place);
    addEventListener('scroll', place, true);
  });
}

function close(returnFocus = true) {
  if (!pop) return;
  const { btn } = st;
  pop.remove(); pop = null;
  btn.setAttribute('aria-expanded', 'false');
  document.removeEventListener('pointerdown', outside, true);
  document.removeEventListener('keydown', onKey, true);
  removeEventListener('resize', place);
  removeEventListener('scroll', place, true);
  st = null;
  if (returnFocus) btn.focus();
}

const outside = (e) => { if (pop && !pop.contains(e.target) && !st.btn.contains(e.target)) close(false); };
const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };

function place() {
  if (!pop || !st) return;
  const r = st.btn.getBoundingClientRect();
  if (innerWidth < 560) { pop.classList.add('sheet'); pop.style.left = ''; pop.style.top = ''; return; }
  pop.classList.remove('sheet');
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const left = Math.min(Math.max(12, r.left + r.width / 2 - w / 2), innerWidth - w - 12);
  const below = r.bottom + 10, above = r.top - h - 10;
  pop.style.left = `${left}px`;
  pop.style.top = `${below + h > innerHeight - 12 && above > 12 ? above : below}px`;
}

function commit(value, { done = false } = {}) {
  const { input } = st;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  if (done) close();
}

function render(focusSelected = false) {
  const t = now();
  const v = st.input.value || '';
  const selY = +v.slice(0, 4), selM = +v.slice(5, 7), selD = +v.slice(8, 10);
  let title, body, prevOk, nextOk;

  if (st.view === 'years') {
    title = `${st.yearPage} – ${st.yearPage + 11}`;
    prevOk = st.yearPage > MIN_YEAR; nextOk = st.yearPage + 12 <= t.y;
    body = `<div class="dp-grid dp-grid-3">${Array.from({ length: 12 }, (_, i) => st.yearPage + i).map((y) =>
      `<button type="button" class="dp-cell dp-wide${y === selY ? ' sel' : ''}${y === t.y ? ' today' : ''}" data-year="${y}"${y > t.y || y < MIN_YEAR ? ' disabled' : ''}>${y}</button>`).join('')}</div>`;
  } else if (st.view === 'months') {
    title = String(st.year);
    prevOk = st.year > MIN_YEAR; nextOk = st.year < t.y;
    body = `<div class="dp-grid dp-grid-3">${MONTHS.map((name, i) => {
      const m = i + 1, future = st.year > t.y || (st.year === t.y && m > t.m);
      return `<button type="button" class="dp-cell dp-wide${st.year === selY && m === selM ? ' sel' : ''}${st.year === t.y && m === t.m ? ' today' : ''}" data-month="${m}"${future ? ' disabled' : ''}>${name}</button>`;
    }).join('')}</div>`;
  } else {
    title = `${MONTHS[st.month - 1]} ${st.year}`;
    prevOk = st.year > MIN_YEAR || st.month > 1; nextOk = st.year < t.y || (st.year === t.y && st.month < t.m);
    const first = (new Date(st.year, st.month - 1, 1).getDay() + 6) % 7; // Monday first
    const daysIn = new Date(st.year, st.month, 0).getDate();
    const prevDays = new Date(st.year, st.month - 1, 0).getDate();
    const cells = [];
    for (let i = first - 1; i >= 0; i--) cells.push(`<span class="dp-cell out" aria-hidden="true">${prevDays - i}</span>`);
    for (let d = 1; d <= daysIn; d++) {
      const future = st.year > t.y || (st.year === t.y && (st.month > t.m || (st.month === t.m && d > t.d)));
      const sel = st.year === selY && st.month === selM && d === selD;
      cells.push(`<button type="button" class="dp-cell${sel ? ' sel' : ''}${st.year === t.y && st.month === t.m && d === t.d ? ' today' : ''}" data-day="${d}" aria-label="${d} ${MONTHS[st.month - 1]} ${st.year}"${future ? ' disabled' : ''}>${d}</button>`);
    }
    body = `<div class="dp-week">${DAYS.map((d) => `<span>${d}</span>`).join('')}</div><div class="dp-grid dp-grid-7">${cells.join('')}</div>`;
  }

  const monthChosen = st.year === selY && st.month === selM;
  const footer = st.view === 'days'
    ? `<button type="button" class="dp-link" data-act="clear">Clear</button>${monthChosen && selD ? `<button type="button" class="dp-link strong" data-act="noday">No specific day</button>` : `<button type="button" class="dp-link strong" data-act="month">${monthChosen ? 'Done' : `Use ${MONTHS[st.month - 1]} ${st.year}`}</button>`}`
    : `<button type="button" class="dp-link" data-act="clear">Clear</button><span class="dp-hint">${st.view === 'months' ? 'Pick a month, then a day if you like' : 'Pick a year'}</span>`;

  pop.innerHTML = `
    <div class="dp-head">
      <button type="button" class="dp-nav" data-nav="-1" aria-label="Previous"${prevOk ? '' : ' disabled'}>${CHEV_L}</button>
      <button type="button" class="dp-title" data-act="zoom" aria-label="${st.view === 'years' ? 'Years' : `Change ${st.view === 'days' ? 'month' : 'year'}`}">${title}</button>
      <button type="button" class="dp-nav" data-nav="1" aria-label="Next"${nextOk ? '' : ' disabled'}>${CHEV_R}</button>
    </div>
    <div class="dp-body dp-${st.view}">${body}</div>
    <div class="dp-foot">${footer}</div>`;

  pop.querySelectorAll('button').forEach((b) => b.addEventListener('click', onClick));
  if (focusSelected) (pop.querySelector('.dp-cell.sel:not([disabled])') || pop.querySelector('.dp-cell.today:not([disabled])') || pop.querySelector('.dp-cell:not([disabled]):not(.out)'))?.focus();
}

function onClick(e) {
  const b = e.currentTarget;
  if (b.dataset.nav) {
    const n = +b.dataset.nav;
    if (st.view === 'years') st.yearPage += 12 * n;
    else if (st.view === 'months') st.year += n;
    else { st.month += n; if (st.month < 1) { st.month = 12; st.year--; } if (st.month > 12) { st.month = 1; st.year++; } }
    return render();
  }
  if (b.dataset.year) { st.year = +b.dataset.year; st.view = 'months'; return render(true); }
  if (b.dataset.month) {
    st.month = +b.dataset.month; st.view = 'days';
    commit(`${st.year}-${pad(st.month)}`); // the month alone is a complete answer
    return render(true);
  }
  if (b.dataset.day) return commit(`${st.year}-${pad(st.month)}-${pad(+b.dataset.day)}`, { done: true });
  const act = b.dataset.act;
  if (act === 'zoom') { if (st.view === 'days') st.view = 'months'; else if (st.view === 'months') { st.view = 'years'; st.yearPage = st.year - ((st.year - MIN_YEAR) % 12); } return render(true); }
  if (act === 'clear') return commit('', { done: true });
  if (act === 'noday' || act === 'month') return commit(`${st.year}-${pad(st.month)}`, { done: true });
}
