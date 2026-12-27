/* V121 — Dashboard Icon Customizer
 * Lets the signed-in user replace the Dashboard dock icon with their own
 * picture. The picture is read from a file input, resized on a canvas to a
 * safe square icon, stored as a base64 data URL in localStorage, and applied
 * to the Dashboard dock button. A reset restores the default grid icon.
 *
 * Reuses the same safe-processing approach as member-photo-v73.js:
 *   - file size cap (5 MB)
 *   - canvas resize to a small square
 *   - JPEG quality ladder with a data-URL size cap
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'lso_dashboard_icon_v1';
  const MAX_INPUT_BYTES = 5 * 1024 * 1024;
  const MAX_DATA_URL_CHARS = 120_000;
  const TARGET_SIZES = [256, 224, 192, 160];
  const QUALITIES = [0.92, 0.88, 0.84, 0.80, 0.74];
  const el = (id) => document.getElementById(id);
  const DEFAULT_ICON_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.6" rx="1"/><rect x="14" y="3" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.6" rx="1"/><rect x="3" y="14" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.6" rx="1"/><rect x="14" y="14" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.6" rx="1"/></svg>';

  function dockDashboardButton() {
    return document.querySelector('.floating-island .dock-item[data-view="dashboardView"]');
  }

  function getStoredIcon() {
    try { return String(localStorage.getItem(STORAGE_KEY) || ''); } catch { return ''; }
  }

  function setStoredIcon(dataUrl) {
    try {
      if (dataUrl) localStorage.setItem(STORAGE_KEY, dataUrl);
      else localStorage.removeItem(STORAGE_KEY);
    } catch { /* storage full or unavailable — the icon simply won't persist */ }
  }

  // Render the icon into the dock button. A custom picture becomes an <img>
  // sized to fit the dock icon container; otherwise the default grid SVG.
  function applyIconToDock(dataUrl) {
    const button = dockDashboardButton();
    if (!button) return;
    if (dataUrl) {
      button.innerHTML = `<img class="dock-custom-icon" src="${dataUrl}" alt="" aria-hidden="true" />`;
    } else {
      button.innerHTML = DEFAULT_ICON_SVG;
    }
  }

  function renderPreview(dataUrl) {
    const preview = el('dashboardIconPreview');
    if (!preview) return;
    preview.innerHTML = dataUrl
      ? `<img class="dashboard-icon-preview-img" src="${dataUrl}" alt="Dashboard icon preview" />`
      : DEFAULT_ICON_SVG;
  }

  function setStatus(text) {
    const status = el('dashboardIconStatus');
    if (status) status.textContent = text;
  }

  function updateResetVisibility(hasCustom) {
    const reset = el('dashboardIconReset');
    if (reset) reset.classList.toggle('hidden', !hasCustom);
  }

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      let settled = false;
      const fail = (message) => {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        reject(new Error(message || 'The selected image could not be read.'));
      };
      image.onload = () => {
        if (settled) return;
        const width = Number(image.naturalWidth || image.width || 0);
        const height = Number(image.naturalHeight || image.height || 0);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return fail('The selected image has invalid dimensions.');
        settled = true;
        resolve({ width, height, element: image, close() { URL.revokeObjectURL(url); } });
      };
      image.onerror = () => fail('The selected image could not be decoded by this browser.');
      image.decoding = 'async';
      image.src = url;
    });
  }

  // Crop to a square (cover) and resize down to a safe icon size, then export
  // as a JPEG data URL that stays under the size cap.
  async function compressIcon(file) {
    if (!file || !/^image\/(jpeg|png|webp|gif)$/i.test(file.type || '')) {
      throw new Error('Choose a JPEG, PNG, WebP, or GIF image.');
    }
    if (file.size > MAX_INPUT_BYTES) throw new Error('The picture is larger than 5 MB. Choose a smaller image.');
    const source = await loadImage(file);
    try {
      const square = Math.min(source.width, source.height);
      const offsetX = Math.round((source.width - square) / 2);
      const offsetY = Math.round((source.height - square) / 2);
      for (const size of TARGET_SIZES) {
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) throw new Error('This browser cannot optimize the picture.');
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, size, size);
        ctx.imageSmoothingEnabled = true;
        try { ctx.imageSmoothingQuality = 'high'; } catch {}
        try { ctx.drawImage(source.element, offsetX, offsetY, square, square, 0, 0, size, size); }
        catch (error) { console.error('Dashboard icon canvas draw failed:', error); throw new Error('This browser could not prepare the selected picture.'); }
        for (const quality of QUALITIES) {
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          if (dataUrl.length <= MAX_DATA_URL_CHARS) return dataUrl;
        }
      }
      throw new Error('The picture could not be reduced to a safe icon size. Try a simpler or smaller image.');
    } finally { source.close?.(); }
  }

  async function handleUpload(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    const uploadBtn = el('dashboardIconUpload');
    try {
      if (uploadBtn) uploadBtn.disabled = true;
      setStatus('Preparing your picture…');
      const dataUrl = await compressIcon(file);
      setStoredIcon(dataUrl);
      applyIconToDock(dataUrl);
      renderPreview(dataUrl);
      updateResetVisibility(true);
      const kb = Math.max(1, Math.round((dataUrl.length * 0.75) / 1024));
      setStatus(`Custom Dashboard icon saved (~${kb} KB). It will appear in the dock now and on future visits.`);
      window.LSOApp?.showToast?.('Dashboard icon updated.');
    } catch (error) {
      console.error('Dashboard icon processing failed:', error);
      setStatus(error.message || 'The picture could not be processed.');
      window.LSOApp?.showToast?.(error.message || 'The picture could not be processed.', true);
    } finally {
      input.value = '';
      if (uploadBtn) uploadBtn.disabled = false;
    }
  }

  function handleReset() {
    setStoredIcon('');
    applyIconToDock('');
    renderPreview('');
    updateResetVisibility(false);
    setStatus('No custom picture set — using the default Dashboard icon.');
    window.LSOApp?.showToast?.('Dashboard icon reset to default.');
  }

  function initialize() {
    const stored = getStoredIcon();
    applyIconToDock(stored);
    renderPreview(stored);
    updateResetVisibility(Boolean(stored));
    if (!stored) setStatus('No custom picture set — using the default Dashboard icon.');

    el('dashboardIconUpload')?.addEventListener('click', () => el('dashboardIconInput')?.click());
    el('dashboardIconInput')?.addEventListener('change', handleUpload);
    el('dashboardIconReset')?.addEventListener('click', handleReset);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
  } else {
    initialize();
  }
})();
