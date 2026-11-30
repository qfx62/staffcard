// Public profile page: Share button + "Leave a vouch".
import { VOUCH, animateStats, fitCard, toast, wireAvatarFallback, wireDetails, wireExpanders, wireShare, wireTilt } from './shared.mjs?v=16';
import { play } from './sfx.mjs?v=1';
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

const cta = document.getElementById('vouchCta');
if (cta) {
  const handle = cta.dataset.handle;
  const btn = document.getElementById('vouchBtn'), msg = document.getElementById('vouchMsg');
  const dlg = document.getElementById('vouchDlg'), form = document.getElementById('vouchForm');
  const err = document.getElementById('vdErr'), count = document.getElementById('vdCount'), send = document.getElementById('vdSend');
  const done = (text) => { msg.textContent = text; btn.remove(); cta.classList.add('done'); };

  const state = await fetch(`/api/vouch?handle=${encodeURIComponent(handle)}`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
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

  form.text.addEventListener('input', () => { count.textContent = `${form.text.value.length}/${VOUCH.max}`; });
  document.getElementById('vdCancel').onclick = () => dlg.close();
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const rating = +(form.querySelector('input[name="rating"]:checked')?.value || 0);
    const text = form.text.value.trim();
    const fail = (t) => { err.textContent = t; err.hidden = false; play('error'); };
    if (!rating) return fail('Pick a star rating.');
    if (text.length < VOUCH.min) return fail(`Write at least ${VOUCH.min} characters so it's useful to others.`);
    send.classList.add('busy'); send.textContent = 'Sending…';
    try {
      const r = await fetch('/api/vouch', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle, rating, text }) });
      const data = await r.json().catch(() => ({}));
      if (r.status === 401) { location.href = `/api/auth/login?next=${encodeURIComponent('/u/' + handle)}`; return; }
      if (!r.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      dlg.close();
      done('Thanks! Your vouch is waiting for review and appears on the card once approved.');
      toast('Vouch sent for review');
    } catch (ex) { fail(ex.message); }
    finally { send.classList.remove('busy'); send.textContent = 'Send vouch'; }
  });
}
