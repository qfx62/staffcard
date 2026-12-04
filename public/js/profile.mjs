// Public profile page: Share button + "Leave a vouch".
import { VOUCH, animateStats, fitCard, toast, wireAvatarFallback, wireDetails, wireExpanders, wireShare, wireTilt } from './shared.mjs?v=20';
import { play } from './sfx.mjs?v=2';
wireAvatarFallback();

// The planet behind the card (skipped on very small or data-saving connections; the CSS background stays).
const sky = document.querySelector('canvas.sky');
if (sky && !navigator.connection?.saveData) {
  import('./planet.mjs?v=1')
    .then(({ mountPlanet }) => { if (!mountPlanet(sky, sky.dataset)) sky.remove(); })
    .catch(() => sky.remove());
}
wireShare();
wireDetails();
const refit = fitCard();
wireExpanders(document, refit);
wireTilt();
animateStats();

/* ---------- like button: one like per person, can be taken back ---------- */
const likeBtn = document.getElementById('likeBtn');
if (likeBtn) {
  const handle = document.getElementById('likeBar').dataset.handle;
  const countEl = document.getElementById('likeCount'), labelEl = likeBtn.querySelector('.like-label');
  let liked = false, count = +countEl.textContent || 0, busy = false;
  const render = (roll) => {
    likeBtn.classList.toggle('on', liked);
    likeBtn.setAttribute('aria-pressed', String(liked));
    likeBtn.setAttribute('aria-label', `${liked ? 'Liked' : 'Like this card'} (${count} ${count === 1 ? 'like' : 'likes'})`);
    labelEl.textContent = liked ? 'Liked' : 'Like';
    if (String(count) !== countEl.textContent) {
      countEl.textContent = count;
      if (roll) { countEl.classList.remove('roll'); void countEl.offsetWidth; countEl.classList.add('roll'); }
    }
  };
  const burst = () => {
    likeBtn.classList.remove('pop'); void likeBtn.offsetWidth; likeBtn.classList.add('pop');
    const heart = likeBtn.querySelector('.like-heart');
    for (let i = 0; i < 8; i++) {
      const s = document.createElement('i');
      s.className = 'like-spark';
      s.style.setProperty('--a', `${i * 45 + 22}deg`);
      s.style.setProperty('--c', i % 2 ? '#c9b8ff' : '#ff8fc0');
      heart.append(s);
      setTimeout(() => s.remove(), 700);
    }
  };
  const state = await fetch(`/api/like?handle=${encodeURIComponent(handle)}`, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (state) { liked = state.liked; count = state.count; render(false); }
  if (state?.self) {
    likeBtn.removeAttribute('href'); likeBtn.setAttribute('aria-disabled', 'true');
    labelEl.textContent = count === 1 ? 'like on your card' : 'likes on your card';
    likeBtn.prepend(likeBtn.querySelector('.like-heart'));
    likeBtn.append(labelEl); countEl.style.borderLeft = '0'; countEl.style.paddingLeft = '0';
  } else if (state?.signedIn) {
    likeBtn.removeAttribute('href'); likeBtn.tabIndex = 0;
    const toggle = async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      const before = { liked, count };
      liked = !liked; count += liked ? 1 : -1;
      render(true);
      if (liked) { burst(); play('like'); navigator.vibrate?.(10); } else play('tick');
      try {
        const r = await fetch('/api/like', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle, like: liked }) });
        const data = await r.json().catch(() => ({}));
        if (r.status === 401) { location.href = `/api/auth/login?next=${encodeURIComponent('/u/' + handle)}`; return; }
        if (!r.ok) throw new Error(data.error || 'Could not save your like.');
        liked = data.liked; count = data.count; render(false);
      } catch (ex) { ({ liked, count } = before); render(false); toast(ex.message); play('error'); }
      finally { busy = false; }
    };
    likeBtn.addEventListener('click', toggle);
    likeBtn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') toggle(e); });
  }
  // Signed out: the button links to Discord sign-in and comes back to this card.
}

const cta = document.getElementById('vouchCta');
if (cta) {
  const handle = cta.dataset.handle;
  const btn = document.getElementById('vouchBtn'), msg = document.getElementById('vouchMsg');
  const dlg = document.getElementById('vouchDlg'), form = document.getElementById('vouchForm');
  const err = document.getElementById('vdErr'), count = document.getElementById('vdCount'), send = document.getElementById('vdSend');
  const done = (text) => { msg.textContent = text; btn.remove(); cta.classList.add('done'); };
  const WORDS = ['', 'Poor', 'Below average', 'Good', 'Great', 'Outstanding'];
  const score = document.getElementById('vxScore'), stars = [...dlg.querySelectorAll('.vx-row label')];
  const checked = () => +(form.querySelector('input[name="rating"]:checked')?.value || 0);
  // Stars light up to the rating; 1–2 coral, 3 gold, 4–5 mint. Hovering previews, leaving shows the pick again.
  const paint = (n) => {
    dlg.dataset.tier = n ? (n <= 2 ? 'low' : n === 3 ? 'mid' : 'high') : '';
    stars.forEach((l, i) => l.classList.toggle('on', i < n));
    score.querySelector('b').textContent = n ? `${n}.0` : '';
    score.querySelector('span').textContent = n ? WORDS[n] : 'Tap a star';
  };
  stars.forEach((l) => { l.addEventListener('mouseenter', () => paint(+l.dataset.n)); });
  dlg.querySelector('.vx-row').addEventListener('mouseleave', () => paint(checked()));
  form.addEventListener('change', (e) => { if (e.target.name === 'rating') { paint(checked()); stars[checked() - 1]?.classList.add('pop'); setTimeout(() => stars.forEach((l) => l.classList.remove('pop')), 260); } });
  document.getElementById('vdClose').onclick = () => dlg.close();

  const state = await fetch(`/api/vouch?handle=${encodeURIComponent(handle)}`, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (state?.reason === 'self') { msg.textContent = 'This is your card. Share it with people you have worked with so they can vouch for you.'; btn.textContent = 'Edit your card'; btn.href = '/edit/'; btn.className = 'btn btn-ghost'; }
  else if (state?.reason === 'already') done("You've vouched for this card. Thanks!");
  else if (state?.signedIn) {
    btn.removeAttribute('href'); btn.setAttribute('role', 'button'); btn.tabIndex = 0;
    const open = (e) => { e.preventDefault(); err.hidden = true; dlg.showModal(); form.querySelector('input[name="rating"]').focus(); };
    btn.addEventListener('click', open);
    btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); });
  }
  // Not signed in: the button already links to Discord sign-in and comes back here.
  // Vouch request links (yourcard#vouch): jump to the vouch box and open the form when possible.
  if (location.hash === '#vouch') {
    cta.scrollIntoView({ behavior: 'smooth', block: 'center' });
    cta.classList.add('linked');
    if (state?.canVouch && btn.isConnected) setTimeout(() => btn.click(), 500);
  }

  form.text.addEventListener('input', () => {
    const n = form.text.value.trim().length;
    count.textContent = n < VOUCH.min ? `${VOUCH.min - n} more to go` : `${form.text.value.length}/${VOUCH.max}`;
    count.classList.toggle('ok', n >= VOUCH.min);
    if (!err.hidden) err.hidden = true;
  });
  count.textContent = `At least ${VOUCH.min} characters`;
  document.getElementById('vdCancel').onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const rating = +(form.querySelector('input[name="rating"]:checked')?.value || 0);
    const text = form.text.value.trim();
    const fail = (t) => { err.textContent = t; err.hidden = false; play('error'); };
    if (!rating) return fail('Pick a star rating.');
    if (text.length < VOUCH.min) return fail(`Write at least ${VOUCH.min} characters so it's useful to others.`);
    if (send.dataset.sent) { dlg.close(); return; }
    send.classList.add('busy'); send.textContent = 'Sending…'; send.disabled = true;
    try {
      const r = await fetch('/api/vouch', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle, rating, text }) });
      const data = await r.json().catch(() => ({}));
      if (r.status === 401) { location.href = `/api/auth/login?next=${encodeURIComponent('/u/' + handle)}`; return; }
      if (!r.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      // Sent: the dialog turns into a short confirmation; "Done" closes it.
      form.classList.add('sent');
      document.getElementById('vxBody').hidden = true;
      document.getElementById('vxDone').hidden = false;
      send.dataset.sent = '1'; send.classList.remove('busy'); send.disabled = false; send.textContent = 'Done';
      document.getElementById('vdCancel').hidden = true;
      play('success');
      done('Thanks! Your vouch is waiting for review and appears on the card once approved.');
      send.focus();
      return;
    } catch (ex) { fail(ex.message); }
    send.classList.remove('busy'); send.disabled = false; send.textContent = 'Send vouch';
  });
}

/* ---------- report this card (only admins see reports) ---------- */
const reportBtn = document.getElementById('reportBtn');
if (reportBtn) {
  const dlg = document.getElementById('reportDlg'), form = document.getElementById('reportForm');
  const handle = form.dataset.handle, err = document.getElementById('rpErr'), send = document.getElementById('rpSend');
  const state = await fetch(`/api/report?handle=${encodeURIComponent(handle)}`, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const markDone = () => { reportBtn.replaceWith(Object.assign(document.createElement('span'), { textContent: 'Reported. Our team is looking at it.', style: 'font-size:13px;color:var(--muted-2)' })); };
  if (state?.self) reportBtn.parentElement.remove();
  else if (state?.already) markDone();
  else if (state?.signedIn) {
    reportBtn.removeAttribute('href'); reportBtn.setAttribute('role', 'button'); reportBtn.tabIndex = 0;
    const open = (e) => { e.preventDefault(); err.hidden = true; dlg.showModal(); };
    reportBtn.addEventListener('click', open);
    reportBtn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); });
  }
  form.text.addEventListener('input', () => { document.getElementById('rpCount').textContent = `${form.text.value.length}/1000`; });
  document.getElementById('rpCancel').onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const reason = form.querySelector('input[name="reason"]:checked')?.value;
    const text = form.text.value.trim();
    const fail = (t) => { err.textContent = t; err.hidden = false; play('error'); };
    if (!reason) return fail('Pick what is wrong.');
    if (text.length < 10) return fail('Tell us a bit more (at least 10 characters).');
    send.classList.add('busy'); send.textContent = 'Sending…';
    try {
      const r = await fetch('/api/report', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle, reason, text }) });
      const data = await r.json().catch(() => ({}));
      if (r.status === 401) { location.href = `/api/auth/login?next=${encodeURIComponent('/u/' + handle)}`; return; }
      if (!r.ok && r.status !== 409) throw new Error(data.error || 'Something went wrong. Please try again.');
      dlg.close(); markDone(); toast(data.message || data.error || 'Report sent');
    } catch (ex) { fail(ex.message); }
    finally { send.classList.remove('busy'); send.textContent = 'Send report'; }
  });
}
