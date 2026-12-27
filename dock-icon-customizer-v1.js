/* V122 — Dock Icon Customizer
 * Lets a signed-in user replace ANY icon in the floating-island navigation
 * dock with their own picture, and reset any icon back to its default.
 *
 * Each dock icon is a target identified by a stable key. A custom picture is
 * read from a file input, resized on a canvas to a safe square icon, exported
 * as a JPEG data URL under a size cap, and stored in localStorage under a
 * per-icon key. On load, any stored pictures are applied to their dock buttons.
 *
 * Reuses the same safe-processing approach as member-photo-v73.js:
 *   - file size cap (5 MB)
 *   - canvas resize to a small square (cover-crop)
 *   - JPEG quality ladder with a data-URL size cap
 */
(() => {
  'use strict';

  const STORAGE_PREFIX = 'lso_dock_icon_';
  const MAX_INPUT_BYTES = 5 * 1024 * 1024;
  const MAX_DATA_URL_CHARS = 120_000;
  const TARGET_SIZES = [256, 224, 192, 160];
  const QUALITIES = [0.92, 0.88, 0.84, 0.80, 0.74];
  const el = (id) => document.getElementById(id);

  // Every dock icon, in dock order. `selector` finds the live dock button.
  const TARGETS = [
    { key: 'dashboard', label: 'Dashboard', selector: '.floating-island .dock-item[data-view="dashboardView"]' },
    { key: 'members', label: 'Members', selector: '.floating-island .dock-item[data-view="membersView"]' },
    { key: 'contract', label: 'Contract Maker', selector: '.floating-island .dock-item[data-view="contractView"]' },
    { key: 'interview', label: 'Interview', selector: '.floating-island .dock-item[data-view="interviewView"]' },
    { key: 'monthly', label: 'Monthly Report', selector: '.floating-island .dock-item[data-view="monthlyReportView"]' },
    { key: 'attendance', label: 'Attendance', selector: '.floating-island .dock-item[data-view="attendanceView"]' },
    { key: 'duty', label: 'Duty Hours', selector: '.floating-island .dock-item[data-view="dutyHoursView"]' },
    { key: 'ownAttendance', label: 'My Attendance', selector: '.floating-island .dock-item[data-view="ownAttendanceView"]' },
    { key: 'account', label: 'Account', selector: '.floating-island #dockAccountButton' },
    { key: 'system', label: 'System Administration', selector: '.floating-island .dock-item[data-view="systemHealthView"]' },
    { key: 'data', label: 'Data & Recovery', selector: '.floating-island .dock-item[data-view="dataView"]' },
    { key: 'logout', label: 'Log Out', selector: '.floating-island #logoutButton' },
  ];

  const storageKey = (key) => STORAGE_PREFIX + key;

  // Capture each button's original SVG once, so reset can restore it exactly.
  const defaults = {};
  function captureDefaults() {
    TARGETS.forEach((target) => {
      const button = document.querySelector(target.selector);
      defaults[target.key] = button ? button.innerHTML : '';
    });
  }

  function dockButton(key) {
    const target = TARGETS.find((t) => t.key === key);
    return target ? document.querySelector(target.selector) : null;
  }

  function getStoredIcon(key) {
    try { return String(localStorage.getItem(storageKey(key)) || ''); } catch { return ''; }
  }

  function setStoredIcon(key, dataUrl) {
    try {
      if (dataUrl) localStorage.setItem(storageKey(key), dataUrl);
      else localStorage.removeItem(storageKey(key));
    } catch { /* storage full or unavailable — the icon simply won't persist */ }
  }

  // Render an icon (custom picture or default SVG) into a container.
  function iconHtml(key, dataUrl) {
    if (dataUrl) return `<img class="dock-custom-icon" src="${dataUrl}" alt="" aria-hidden="true" />`;
    return defaults[key] || '';
  }

  function applyIconToDock(key, dataUrl) {
    const button = dockButton(key);
    if (!button) return;
    button.innerHTML = iconHtml(key, dataUrl);
  }

  function renderPreview(key, dataUrl) {
    const preview = el('dockIconPreview');
    if (!preview) return;
    preview.innerHTML = iconHtml(key, dataUrl);
  }

  function setStatus(text) {
    const status = el('dockIconStatus');
    if (status) status.textContent = text;
  }

  function updateResetVisibility(hasCustom) {
    const reset = el('dockIconReset');
    if (reset) reset.classList.toggle('hidden', !hasCustom);
  }

  let selectedKey = TARGETS[0].key;

  function selectTarget(key) {
    selectedKey = key;
    const dataUrl = getStoredIcon(key);
    renderPreview(key, dataUrl);
    updateResetVisibility(Boolean(dataUrl));
    const label = (TARGETS.find((t) => t.key === key) || {}).label || key;
    setStatus(dataUrl
      ? `${label} is using your custom picture. Upload a new one or reset to the default.`
      : `${label} is using the default icon. Upload a picture to customize it.`);
    // reflect selection in the grid
    document.querySelectorAll('.dock-icon-option').forEach((node) => {
      const active = node.dataset.key === key;
      node.classList.toggle('selected', active);
      node.setAttribute('aria-checked', String(active));
    });
  }

  function buildGrid() {
    const grid = el('dockIconGrid');
    if (!grid) return;
    grid.innerHTML = '';
    TARGETS.forEach((target) => {
      const dataUrl = getStoredIcon(target.key);
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'dock-icon-option';
      option.dataset.key = target.key;
      option.setAttribute('role', 'radio');
      option.setAttribute('aria-checked', 'false');
      option.title = target.label;
      option.innerHTML =
        `<span class="dock-icon-option-thumb">${iconHtml(target.key, dataUrl)}</span>` +
        `<span class="dock-icon-option-label">${target.label}</span>`;
      option.addEventListener('click', () => selectTarget(target.key));
      grid.appendChild(option);
    });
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
        catch (error) { console.error('Dock icon canvas draw failed:', error); throw new Error('This browser could not prepare the selected picture.'); }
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
    const uploadBtn = el('dockIconUpload');
    const label = (TARGETS.find((t) => t.key === selectedKey) || {}).label || selectedKey;
    try {
      if (uploadBtn) uploadBtn.disabled = true;
      setStatus(`Preparing your picture for ${label}…`);
      const dataUrl = await compressIcon(file);
      setStoredIcon(selectedKey, dataUrl);
      applyIconToDock(selectedKey, dataUrl);
      renderPreview(selectedKey, dataUrl);
      updateResetVisibility(true);
      // refresh the grid thumbnail for this icon
      const option = document.querySelector(`.dock-icon-option[data-key="${selectedKey}"] .dock-icon-option-thumb`);
      if (option) option.innerHTML = iconHtml(selectedKey, dataUrl);
      const kb = Math.max(1, Math.round((dataUrl.length * 0.75) / 1024));
      setStatus(`${label} updated with your picture (~${kb} KB). It appears in the dock now and on future visits.`);
      window.LSOApp?.showToast?.(`${label} icon updated.`);
    } catch (error) {
      console.error('Dock icon processing failed:', error);
      setStatus(error.message || 'The picture could not be processed.');
      window.LSOApp?.showToast?.(error.message || 'The picture could not be processed.', true);
    } finally {
      input.value = '';
      if (uploadBtn) uploadBtn.disabled = false;
    }
  }

  function handleReset() {
    setStoredIcon(selectedKey, '');
    applyIconToDock(selectedKey, '');
    renderPreview(selectedKey, '');
    updateResetVisibility(false);
    const label = (TARGETS.find((t) => t.key === selectedKey) || {}).label || selectedKey;
    setStatus(`${label} reset to the default icon.`);
    const option = document.querySelector(`.dock-icon-option[data-key="${selectedKey}"] .dock-icon-option-thumb`);
    if (option) option.innerHTML = iconHtml(selectedKey, '');
    window.LSOApp?.showToast?.(`${label} icon reset to default.`);
  }

  function initialize() {
    captureDefaults();
    // Apply any stored custom pictures to the dock.
    TARGETS.forEach((target) => {
      const dataUrl = getStoredIcon(target.key);
      if (dataUrl) applyIconToDock(target.key, dataUrl);
    });
    buildGrid();
    selectTarget(selectedKey);

    el('dockIconUpload')?.addEventListener('click', () => el('dockIconInput')?.click());
    el('dockIconInput')?.addEventListener('change', handleUpload);
    el('dockIconReset')?.addEventListener('click', handleReset);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
  } else {
    initialize();
  }
})();
