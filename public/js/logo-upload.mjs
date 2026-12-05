// Server logo uploader for staff history roles (editor).
// Empty: a drop zone with the StaffCard "S". Uploading: file card with a live percentage, progress bar and
// "x KB of y KB". Done: the bar turns green, "Completed" fades in and Change / Remove slide out.
const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
const MAX_INPUT = 8_000_000;
const sfx = (name) => document.dispatchEvent(new CustomEvent('sc:sfx', { detail: name }));
const fmtSize = (b) => (b >= 1_000_000 ? `${(b / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1000))} KB`);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m7.5 12.5 3 3 6-6.5"/></svg>';
const UP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>';

/** Square-crops and resizes to 256px WebP (PNG fallback) so uploads stay small. */
async function prepare(file) {
  const bmp = await createImageBitmap(file);
  const size = 256, cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const s = Math.min(bmp.width, bmp.height);
  cv.getContext('2d').drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
  let blob = await new Promise((r) => cv.toBlob(r, 'image/webp', 0.9));
  if (!blob || blob.type !== 'image/webp') blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
  return blob;
}

/** POST with real upload progress (fetch can't report it). */
function send(blob, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/server-logo');
    x.withCredentials = true;
    x.setRequestHeader('content-type', blob.type);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => {
      let data = {};
      try { data = JSON.parse(x.responseText); } catch {}
      if (x.status >= 200 && x.status < 300) resolve(data); else reject(new Error(data.error || 'Upload failed. Try again.'));
    };
    x.onerror = () => reject(new Error('Upload failed. Check your connection.'));
    x.send(blob);
  });
}

/**
 * Mounts the uploader into `box`. value: current logo ID or null. onChange(logoId|null) after upload/remove.
 * Returns { get() } for reading the current logo ID.
 */
export function mountLogoField(box, { value = null, onChange = () => {} } = {}) {
  let logo = value, busy = false;
  box.classList.add('lu');
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: ACCEPT, className: 'sr', tabIndex: -1 });

  const empty = () => {
    box.dataset.state = 'empty';
    box.innerHTML = `<button type="button" class="lu-drop" data-sfx="tap">
      <span class="lu-thumb is-default"><img src="/logo.png" alt=""></span>
      <span class="lu-text"><b>${UP}Upload server logo</b><small>PNG, JPG or WebP. Square works best. Without one, the server's Discord icon from your invite is shown.</small></span>
    </button>`;
    box.append(input);
    box.querySelector('.lu-drop').onclick = () => input.click();
  };

  const card = ({ name, src, state }) => {
    box.dataset.state = state;
    box.innerHTML = `<div class="lu-card">
      <span class="lu-thumb"><img src="${esc(src)}" alt=""></span>
      <div class="lu-main">
        <div class="lu-top"><b class="lu-name">${esc(name)}</b><span class="lu-pct">0%</span><span class="lu-done">${CHECK}Completed</span></div>
        <div class="lu-bar"><i></i></div>
        <small class="lu-size"></small>
        <div class="lu-actions"><button type="button" class="lu-btn" data-act="change">Change</button><button type="button" class="lu-btn danger" data-act="remove" data-sfx="close">Remove</button></div>
      </div>
    </div>`;
    box.append(input);
    box.querySelector('[data-act="change"]').onclick = () => input.click();
    box.querySelector('[data-act="remove"]').onclick = () => { logo = null; empty(); onChange(null); };
  };

  const done = (name, src, bytes) => {
    card({ name, src, state: 'done' });
    box.querySelector('.lu-bar i').style.width = '100%';
    box.querySelector('.lu-pct').textContent = '100%';
    box.querySelector('.lu-size').textContent = bytes ? `${fmtSize(bytes)} of ${fmtSize(bytes)}` : 'Shown on your card';
  };

  async function upload(file) {
    if (busy || !file) return;
    const err = (msg) => { busy = false; logo ? done('Server logo', `/api/server-logo/${logo}`) : empty(); sfx('error'); box.insertAdjacentHTML('beforeend', `<p class="lu-err" role="alert">${esc(msg)}</p>`); };
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return err('Use a PNG, JPG or WebP image.');
    if (file.size > MAX_INPUT) return err('That image is over 8 MB.');
    busy = true;
    let blob;
    try { blob = await prepare(file); } catch { return err("That image couldn't be read."); }
    const src = URL.createObjectURL(blob);
    card({ name: file.name, src, state: 'uploading' });
    sfx('lift');
    const bar = box.querySelector('.lu-bar i'), pct = box.querySelector('.lu-pct'), size = box.querySelector('.lu-size');
    // The shown progress follows the real upload but never jumps: small logos upload instantly,
    // so it also takes at least ~1.6s to fill, like a native progress card.
    let real = 0, shown = 0, finished = false;
    const t0 = performance.now(), MIN = 1600;
    const frame = (now) => {
      const timeP = Math.min(1, (now - t0) / MIN);
      // While sending: follow the real progress (or creep forward), but hold below 90%. Once the server answered: run to 100%.
      const target = finished ? timeP : Math.min(0.9, Math.max(real * 0.9, timeP * 0.5));
      shown += (Math.max(target, shown) - shown) * 0.12;
      if (finished && timeP >= 1 && shown > 0.995) shown = 1;
      bar.style.width = `${(shown * 100).toFixed(1)}%`;
      pct.textContent = `${Math.round(shown * 100)}%`;
      size.textContent = `${fmtSize(blob.size * shown)} of ${fmtSize(blob.size)}`;
      if (shown < 1) requestAnimationFrame(frame);
      else {
        box.dataset.state = 'done';
        busy = false;
        sfx('success');
        onChange(logo);
      }
    };
    requestAnimationFrame(frame);
    try {
      const data = await send(blob, (p) => { real = p; });
      logo = data.logo;
      real = 1; finished = true;
    } catch (e) {
      finished = true; shown = 1; // stop the loop
      URL.revokeObjectURL(src);
      setTimeout(() => err(e.message), 30);
    }
  }

  input.addEventListener('change', () => { const f = input.files[0]; input.value = ''; upload(f); });
  box.addEventListener('dragover', (e) => { if (box.dataset.state !== 'uploading') { e.preventDefault(); box.classList.add('drag'); } });
  box.addEventListener('dragleave', () => box.classList.remove('drag'));
  box.addEventListener('drop', (e) => { e.preventDefault(); box.classList.remove('drag'); upload(e.dataTransfer.files[0]); });

  if (logo) done('Server logo', `/api/server-logo/${logo}`); else empty();
  return { get: () => logo };
}
