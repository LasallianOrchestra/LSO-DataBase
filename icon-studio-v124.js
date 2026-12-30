/* V124 — Custom Icon Studio (Centralized Global Icon Pack)
 * Replaces the per-device V122 dock icon customizer with ONE website-wide
 * icon pack that every account shares:
 *
 *   - The Administrator uploads / previews / applies icons once, in the
 *     Dashboard "Custom Icons" panel (Icon Studio).
 *   - Every customized icon is stored centrally (Supabase: lso_icon_pack,
 *     installed by LSO_ICON_CUSTOMIZER_V124_INSTALL.sql) as a self-contained
 *     inline data URL — no external file paths, so nothing can 404 or break.
 *   - Every browser checks a tiny shared "revision" counter. When the
 *     revision changes (realtime push when available, 20s poll otherwise),
 *     the new pack is downloaded, cached, and applied automatically.
 *   - Non-administrator accounts are viewers only: they receive the same
 *     global icons and never configure anything themselves.
 *
 * Icon slots are marked with data-icon-slot="key" attributes in index.html.
 * Each slot's original markup is captured once so a reset restores it
 * exactly, and a periodic sweep re-applies icons if any other module
 * re-renders a slot element. Transparency (PNG/WebP) is preserved on upload;
 * every picture is square-cropped and downscaled to the existing icon box so
 * layout, dimensions, and alignment are unchanged.
 */
(() => {
  'use strict';

  const BUILD = 'icon-studio-v124';
  const CACHE_KEY = 'lso_icon_pack_cache_v1';
  const LEGACY_PREFIX = 'lso_dock_icon_';
  const LEGACY_CLEAN_KEY = 'lso_icon_pack_legacy_cleaned_v1';

  const MAX_INPUT_BYTES = 5 * 1024 * 1024;
  const MAX_DATA_URL_CHARS = 140_000;
  const TARGET_SIZES = [256, 224, 192, 160];
  const WEBP_QUALITIES = [0.92, 0.88, 0.84, 0.8, 0.74, 0.68];
  const PNG_SIZES = [192, 160, 128];
  const POLL_MS = 20_000;
  const SWEEP_MS = 8_000;
  const RETRY_OFFLINE_MS = 60_000;

  // ---------------------------------------------------------------------------
  // Icon slot registry — V124.5: the navigation dock icons, in dock order,
  // with Attendance / Semester Management / My Attendance as three distinct
  // slots:
  //   Attendance          — the shared attendance module (every account)
  //   Semester Management — the dedicated calendar dock button (#lsoSemesterNav)
  //                         injected by semester-management-v91.js
  //   My Attendance       — the trainee / probationary attendance view
  // selector   finds the live element (must carry the same data-icon-slot).
  // mode       'replace'    the element's whole content becomes the icon.
  //            'firstChild' only the first matching child is replaced
  //                         (used by the notification bell so its badge
  //                         survives), childSelector finds that child.
  // ---------------------------------------------------------------------------
  const GROUPS = [
    {
      key: 'dock',
      label: 'Navigation Dock',
      slots: [
        { key: 'dockDashboard', label: 'Dashboard' },
        { key: 'dockMembers', label: 'Members' },
        { key: 'dockContract', label: 'Contract Maker' },
        { key: 'dockInterview', label: 'Interview' },
        { key: 'dockMonthly', label: 'Monthly Report Attendance' },
        { key: 'dockAttendance', label: 'Attendance' },
        { key: 'dockDuty', label: 'Duty Hours' },
        { key: 'dockOwnAttendance', label: 'My Attendance (Trainee/Probationary)' },
        { key: 'dockSemester', label: 'Semester Management' },
        { key: 'dockAccount', label: 'Account' },
        { key: 'dockSystem', label: 'System Administrator' },
        { key: 'dockData', label: 'Data & Recovery' },
        { key: 'dockLogout', label: 'Log Out' }
      ]
    }
  ];

  const ALL_SLOTS = [];
  GROUPS.forEach((group) => group.slots.forEach((slot) => {
    ALL_SLOTS.push({ ...slot, group: group.key, groupLabel: group.label });
  }));
  const SLOT_KEYS = new Set(ALL_SLOTS.map((slot) => slot.key));
  const SLOT_BY_KEY = new Map(ALL_SLOTS.map((slot) => [slot.key, slot]));

  const el = (id) => document.getElementById(id);
  const slotEl = (key) => document.querySelector(`[data-icon-slot="${key}"]`);

  // --- Shared state ----------------------------------------------------------
  let defaults = {};          // slot key -> original markup
  let pack = {};              // slot key -> custom data URL (central pack)
  let revision = 0;
  let candidate = null;       // { key, dataUrl, kb } previewed but not applied
  let selectedKey = ALL_SLOTS[0]?.key || '';
  let packAvailable = null;   // null unknown, true, false (SQL not installed)
  let lastCheckAt = 0;
  let checking = false;
  let realtimeActive = false;
  let appliedRevision = null;
  let initialized = false;

  // --- Small helpers ---------------------------------------------------------
  function isAdmin() {
    return window.LSOCurrentAccount?.role === 'Administrator';
  }

  function sessionToken() {
    try { return window.LSOCloud?.getSessionToken?.() || ''; } catch { return ''; }
  }

  function client() {
    try { return window.LSOCloud?.client || null; } catch { return null; }
  }

  function toast(message, isError) {
    try { window.LSOApp?.showToast?.(message, isError); } catch { /* toast is optional */ }
  }

  function readCache() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (!parsed || typeof parsed !== 'object') return null;
      return {
        revision: Number(parsed.revision) || 0,
        slots: parsed.slots && typeof parsed.slots === 'object' ? parsed.slots : {}
      };
    } catch { return null; }
  }

  function writeCache() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ revision, slots: pack }));
    } catch { /* storage full — the pack still works for this visit */ }
  }

  // --- Default capture & apply engine ---------------------------------------
  function captureDefaults() {
    ALL_SLOTS.forEach((slot) => {
      const node = slotEl(slot.key);
      if (!node) return; // dynamic slots (e.g. dockSemester) capture lazily
      if (slot.mode === 'firstChild') {
        const child = slot.childSelector ? node.querySelector(slot.childSelector) : node.firstChild;
        defaults[slot.key] = child ? child.outerHTML : '';
      } else {
        defaults[slot.key] = node.innerHTML;
      }
    });
  }

  // Dynamic slots (created by other modules after this script ran, such as the
  // Semester Management dock button) get their original markup captured the
  // first time the element is seen — always BEFORE a custom icon is injected,
  // so a reset can restore the built-in icon exactly.
  function ensureDefault(key) {
    if (defaults[key] !== undefined) return defaults[key];
    const node = slotEl(key);
    if (!node || node.querySelector(`img.lso-custom-icon[data-slot="${key}"]`)) return '';
    const slot = SLOT_BY_KEY.get(key);
    if (!slot) return '';
    if (slot.mode === 'firstChild') {
      const child = slot.childSelector ? node.querySelector(slot.childSelector) : node.firstChild;
      defaults[key] = child ? child.outerHTML : '';
    } else {
      defaults[key] = node.innerHTML;
    }
    return defaults[key];
  }

  function customImgHtml(key, dataUrl) {
    return `<img class="lso-custom-icon" data-slot="${key}" src="${dataUrl}" alt="" aria-hidden="true" draggable="false" />`;
  }

  // Replace the live icon of one slot. Keeps the element itself (and every
  // class, size, and layout property) untouched — only the glyph inside it.
  function applySlot(key, dataUrl) {
    const node = slotEl(key);
    const slot = SLOT_BY_KEY.get(key);
    if (!node || !slot) return;
    if (dataUrl) {
      const existingImg = node.querySelector(`img.lso-custom-icon[data-slot="${key}"]`);
      if (existingImg) {
        if (existingImg.getAttribute('src') !== dataUrl) existingImg.setAttribute('src', dataUrl);
        return;
      }
      if (defaults[key] === undefined) ensureDefault(key); // capture before replacing
      if (slot.mode === 'firstChild') {
        const child = slot.childSelector ? node.querySelector(slot.childSelector) : node.firstChild;
        if (child) child.outerHTML = customImgHtml(key, dataUrl);
        else node.insertAdjacentHTML('afterbegin', customImgHtml(key, dataUrl));
      } else {
        node.innerHTML = customImgHtml(key, dataUrl);
      }
      node.dataset.lsoCustomIcon = key;
    } else {
      // Restore the exact original markup.
      if (node.querySelector(`img.lso-custom-icon[data-slot="${key}"]`)) {
        if (slot.mode === 'firstChild') {
          node.querySelector(`img.lso-custom-icon[data-slot="${key}"]`)?.remove();
          if (defaults[key]) node.insertAdjacentHTML('afterbegin', defaults[key]);
        } else {
          node.innerHTML = defaults[key] || '';
        }
      }
      delete node.dataset.lsoCustomIcon;
    }
  }

  function applyAll() {
    ALL_SLOTS.forEach((slot) => applySlot(slot.key, pack[slot.key] || ''));
    appliedRevision = revision;
  }

  // Other modules may re-render panels; re-apply any custom icon whose glyph
  // was overwritten. Cheap innerHTML check, run on a slow interval.
  function sweep() {
    let changed = false;
    ALL_SLOTS.forEach((slot) => {
      if (!pack[slot.key]) return;
      const node = slotEl(slot.key);
      if (node && !node.querySelector(`img.lso-custom-icon[data-slot="${slot.key}"]`)) {
        applySlot(slot.key, pack[slot.key]);
        changed = true;
      }
    });
    if (changed && isAdmin()) refreshStudioGridThumbs();
  }

  // --- Central pack synchronization -----------------------------------------
  async function fetchRevision() {
    const c = client();
    if (!c) throw new Error('Shared database client is not ready.');
    const { data, error } = await c
      .from('lso_icon_pack_meta')
      .select('revision')
      .eq('id', 1)
      .maybeSingle();
    if (error) throw error;
    packAvailable = Boolean(data);
    return Number(data?.revision) || 0;
  }

  function normalizePackRows(rows) {
    const next = {};
    (Array.isArray(rows) ? rows : []).forEach((row) => {
      const key = String(row?.slot || row?.slot_key || '');
      const data = String(row?.data || row?.data_url || '');
      if (SLOT_KEYS.has(key) && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(data)) {
        next[key] = data;
      }
    });
    return next;
  }

  async function fetchPack() {
    const c = client();
    if (!c) throw new Error('Shared database client is not ready.');
    const token = sessionToken();
    if (token) {
      try {
        const { data, error } = await c.rpc('lso_fetch_icon_pack', { p_token: token });
        if (!error && data?.ok) {
          packAvailable = true;
          return { revision: Number(data.revision) || 0, slots: normalizePackRows(data.slots) };
        }
      } catch { /* fall through to the public table read */ }
    }
    const { data, error } = await c.from('lso_icon_pack').select('slot_key, data_url');
    if (error) throw error;
    packAvailable = true;
    return { revision: 0, slots: normalizePackRows(data) };
  }

  async function checkForUpdates({ force = false } = {}) {
    if (checking) return;
    const now = Date.now();
    if (!force && now - lastCheckAt < 4_000) return;
    checking = true;
    try {
      const serverRevision = await fetchRevision();
      lastCheckAt = Date.now();
      if (!packAvailable) packAvailable = true;
      if (serverRevision !== revision || force) {
        const fetched = await fetchPack();
        const nextRevision = fetched.revision || serverRevision;
        const changedPack = JSON.stringify(fetched.slots) !== JSON.stringify(pack);
        revision = nextRevision;
        pack = fetched.slots;
        writeCache();
        if (changedPack || appliedRevision !== revision) {
          applyAll();
          if (initialized && isAdmin()) {
            refreshStudioGridThumbs();
            updateSyncChip();
            if (changedPack) toast('Custom icons updated from the shared design.', false);
          }
        }
      }
      updateSyncChip();
    } catch (error) {
      const missing = /relation|does not exist|could not find the table|PGRST205|42P01/i
        .test(String(error?.message || error?.code || ''));
      if (missing) packAvailable = false;
      updateSyncChip();
      scheduleNextCheck(packAvailable === false ? RETRY_OFFLINE_MS : POLL_MS);
      return;
    } finally {
      checking = false;
    }
    scheduleNextCheck(POLL_MS);
  }

  let checkTimer = null;
  function scheduleNextCheck(delay = POLL_MS) {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => {
      if (document.hidden) { scheduleNextCheck(POLL_MS); return; }
      checkForUpdates().catch(() => undefined);
    }, delay);
  }

  function queueCheck(force = false) {
    clearTimeout(checkTimer);
    checking = false;
    checkForUpdates({ force }).catch(() => undefined);
  }

  function subscribeRealtime() {
    const c = client();
    if (!c || realtimeActive) return;
    try {
      c.channel('lso-icon-pack-meta-v124')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'lso_icon_pack_meta' }, () => queueCheck(true))
        .subscribe((status) => {
          realtimeActive = status === 'SUBSCRIBED';
        });
    } catch { realtimeActive = false; }
  }

  function updateSyncChip() {
    const chip = el('iconStudioSync');
    if (!chip) return;
    const customCount = Object.keys(pack).length;
    if (packAvailable === false) {
      chip.textContent = 'Pack database not installed — run LSO_ICON_CUSTOMIZER_V124_INSTALL.sql once.';
      chip.classList.add('warn');
    } else {
      chip.classList.remove('warn');
      chip.textContent = realtimeActive
        ? `Global pack synced • v${revision} • ${customCount} custom`
        : `Global pack • v${revision} • ${customCount} custom`;
    }
    chip.classList.toggle('hidden', !isAdmin());
  }

  // --- Studio UI -------------------------------------------------------------
  function currentIconHtml(key, forThumb) {
    const dataUrl = pack[key] || '';
    if (dataUrl) return customImgHtml(key, dataUrl);
    return ensureDefault(key) || '';
  }

  function buildStudioGrid() {
    const host = el('iconStudioGroups');
    if (!host) return;
    host.innerHTML = '';
    GROUPS.forEach((group) => {
      const section = document.createElement('section');
      section.className = 'icon-studio-group';
      const heading = document.createElement('h4');
      heading.className = 'icon-studio-group-title';
      heading.textContent = group.label;
      section.appendChild(heading);

      const grid = document.createElement('div');
      grid.className = 'dock-icon-grid icon-studio-grid';
      grid.setAttribute('role', 'radiogroup');
      grid.setAttribute('aria-label', `${group.label} icons`);

      group.slots.forEach((slot) => {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'dock-icon-option icon-studio-option';
        option.dataset.key = slot.key;
        option.setAttribute('role', 'radio');
        option.setAttribute('aria-checked', String(slot.key === selectedKey));
        option.title = slot.label;
        option.innerHTML =
          `<span class="dock-icon-option-thumb icon-studio-thumb">${currentIconHtml(slot.key)}</span>` +
          `<span class="dock-icon-option-label">${slot.label}</span>` +
          `<span class="icon-studio-flag ${pack[slot.key] ? 'custom' : 'default'}">${pack[slot.key] ? 'Custom' : 'Default'}</span>`;
        option.addEventListener('click', () => selectSlot(slot.key));
        grid.appendChild(option);
      });

      section.appendChild(grid);
      host.appendChild(section);
    });
  }

  function refreshStudioGridThumbs() {
    buildStudioGrid();
    renderStudioPreview();
  }

  function selectSlot(key) {
    selectedKey = key;
    candidate = null;
    const slot = SLOT_BY_KEY.get(key);
    document.querySelectorAll('.icon-studio-option').forEach((node) => {
      const active = node.dataset.key === key;
      node.classList.toggle('selected', active);
      node.setAttribute('aria-checked', String(active));
    });
    renderStudioPreview();
    setStatus(slot
      ? (pack[key]
        ? `${slot.label} currently uses a custom icon for every account. Upload to replace it or reset to the default.`
        : `${slot.label} uses the built-in default icon. Upload a picture to replace it for every account.`)
      : 'Select an icon above to customize it.');
    el('iconStudioReset')?.classList.toggle('hidden', !pack[key]);
    el('iconStudioApply')?.classList.add('hidden');
    el('iconStudioDiscard')?.classList.add('hidden');
    el('iconStudioChoose')?.classList.remove('hidden');
  }

  function renderStudioPreview() {
    const preview = el('iconStudioPreview');
    if (!preview) return;
    if (candidate) {
      preview.innerHTML =
        `<figure class="icon-studio-preview-figure">` +
        `<span class="icon-studio-preview-canvas">${customImgHtml(candidate.key, candidate.dataUrl)}</span>` +
        `<figcaption>Preview — not yet applied</figcaption></figure>` +
        `<figure class="icon-studio-preview-figure icon-studio-preview-actual">` +
        `<span class="icon-studio-preview-canvas">${currentIconHtml(candidate.key)}</span>` +
        `<figcaption>Current (all accounts)</figcaption></figure>`;
    } else {
      preview.innerHTML =
        `<figure class="icon-studio-preview-figure">` +
        `<span class="icon-studio-preview-canvas">${currentIconHtml(selectedKey)}</span>` +
        `<figcaption>${pack[selectedKey] ? 'Current custom icon' : 'Built-in default'}</figcaption></figure>`;
    }
  }

  function setStatus(text) {
    const status = el('iconStudioStatus');
    if (status) status.textContent = text;
  }

  // --- Image processing (transparency-preserving) ----------------------------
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
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
          return fail('The selected image has invalid dimensions.');
        }
        settled = true;
        resolve({ width, height, element: image, close() { URL.revokeObjectURL(url); } });
      };
      image.onerror = () => fail('The selected image could not be decoded by this browser.');
      image.decoding = 'async';
      image.src = url;
    });
  }

  // SVG files without intrinsic width/height would fail to rasterize; give
  // them a clean 256×256 canvas size before drawing.
  async function normalizeSvg(file) {
    const text = await file.text();
    const parsed = new DOMParser().parseFromString(text, 'image/svg+xml');
    const svg = parsed.documentElement;
    if (!svg || svg.querySelector('parsererror')) throw new Error('The SVG file could not be parsed.');
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    if (!svg.getAttribute('viewBox')) {
      const w = parseFloat(svg.getAttribute('width') || '0') || 256;
      const h = parseFloat(svg.getAttribute('height') || '0') || 256;
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    }
    svg.setAttribute('width', '256');
    svg.setAttribute('height', '256');
    const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
    return new File([blob], file.name || 'icon.svg', { type: 'image/svg+xml' });
  }

  // Center-crop to a square, downscale to the icon pipeline size, and export
  // with the alpha channel intact (WebP first, PNG fallback) so transparent
  // PNG icons keep their transparency and fit the existing icon boxes exactly.
  async function compressIcon(file) {
    if (!file || !/^image\/(jpeg|png|webp|gif|svg\+xml)$/i.test(file.type || '')) {
      throw new Error('Choose a PNG, JPEG, WebP, GIF, or SVG image.');
    }
    if (file.size > MAX_INPUT_BYTES) throw new Error('The picture is larger than 5 MB. Choose a smaller image.');
    let source = await loadImage(file.type === 'image/svg+xml' ? await normalizeSvg(file) : file);
    try {
      const square = Math.min(source.width, source.height);
      const offsetX = Math.round((source.width - square) / 2);
      const offsetY = Math.round((source.height - square) / 2);
      const webpSupported = document.createElement('canvas').toDataURL('image/webp').startsWith('data:image/webp');
      const sizes = webpSupported ? TARGET_SIZES : PNG_SIZES;
      let lastError = null;
      for (const size of sizes) {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { alpha: true });
        if (!ctx) throw new Error('This browser cannot prepare the picture.');
        ctx.imageSmoothingEnabled = true;
        try { ctx.imageSmoothingQuality = 'high'; } catch { /* optional */ }
        try {
          ctx.drawImage(source.element, offsetX, offsetY, square, square, 0, 0, size, size);
        } catch (error) {
          lastError = error;
          break;
        }
        if (webpSupported) {
          for (const quality of WEBP_QUALITIES) {
            const dataUrl = canvas.toDataURL('image/webp', quality);
            if (dataUrl.length <= MAX_DATA_URL_CHARS) return dataUrl;
          }
        } else {
          const dataUrl = canvas.toDataURL('image/png');
          if (dataUrl.length <= MAX_DATA_URL_CHARS) return dataUrl;
        }
      }
      if (lastError) {
        console.error('Icon canvas draw failed:', lastError);
        throw new Error('This browser could not prepare the selected picture (SVG with external references is not supported).');
      }
      throw new Error('The picture could not be reduced to a safe icon size. Try a simpler or smaller image.');
    } finally {
      source.close?.();
    }
  }

  // --- Write operations (Administrator only) ---------------------------------
  function guardAdmin(action) {
    if (!isAdmin()) {
      const message = 'Only the Administrator account can change the shared icon pack.';
      setStatus(message);
      toast(message, true);
      return false;
    }
    if (!sessionToken()) {
      const message = 'Sign in again before saving icon changes.';
      setStatus(message);
      toast(message, true);
      return false;
    }
    return true;
  }

  async function rpcSaveIcon(slotKey, dataUrl) {
    const { data, error } = await client().rpc('lso_save_icon', {
      p_token: sessionToken(),
      p_slot: slotKey,
      p_data_url: dataUrl || null
    });
    if (error) throw new Error(error.message || 'The shared database rejected the icon change.');
    if (!data?.ok) throw new Error('The shared database did not confirm the icon change.');
    return data;
  }

  function commitSlotLocally(slotKey, dataUrl, newRevision) {
    if (dataUrl) pack[slotKey] = dataUrl;
    else delete pack[slotKey];
    if (Number(newRevision) > 0) revision = Number(newRevision);
    writeCache();
    applySlot(slotKey, pack[slotKey] || '');
  }

  async function handleUpload(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    const slot = SLOT_BY_KEY.get(selectedKey);
    const chooseBtn = el('iconStudioChoose');
    if (!slot) { input.value = ''; return; }
    if (!guardAdmin('upload')) { input.value = ''; return; }
    try {
      if (chooseBtn) chooseBtn.disabled = true;
      setStatus(`Preparing the picture for ${slot.label}…`);
      const dataUrl = await compressIcon(file);
      candidate = { key: selectedKey, dataUrl, kb: Math.max(1, Math.round(dataUrl.length * 0.75 / 1024)) };
      renderStudioPreview();
      setStatus(`Preview ready (~${candidate.kb} KB). Review it, then choose “Apply to all accounts”. Nothing changes for other accounts until you apply.`);
      el('iconStudioApply')?.classList.remove('hidden');
      el('iconStudioDiscard')?.classList.remove('hidden');
      el('iconStudioChoose')?.classList.add('hidden');
    } catch (error) {
      console.error('Icon processing failed:', error);
      setStatus(error.message || 'The picture could not be processed.');
      toast(error.message || 'The picture could not be processed.', true);
    } finally {
      input.value = '';
      if (chooseBtn) chooseBtn.disabled = false;
    }
  }

  async function applyCandidate() {
    if (!candidate) return;
    const slot = SLOT_BY_KEY.get(candidate.key);
    if (!slot || !guardAdmin('apply')) return;
    const applyBtn = el('iconStudioApply');
    try {
      if (applyBtn) applyBtn.disabled = true;
      setStatus(`Saving ${slot.label} to the shared icon pack…`);
      const result = await rpcSaveIcon(candidate.key, candidate.dataUrl);
      commitSlotLocally(candidate.key, candidate.dataUrl, result.revision);
      candidate = null;
      buildStudioGrid();
      selectSlot(slot.key);
      updateSyncChip();
      setStatus(`${slot.label} applied to the whole website. Every account and device picks it up automatically — usually within seconds.`);
      toast(`${slot.label} icon applied to all accounts.`, false);
    } catch (error) {
      console.error('Icon save failed:', error);
      setStatus(error.message || 'The icon could not be saved.');
      toast(error.message || 'The icon could not be saved.', true);
    } finally {
      if (applyBtn) applyBtn.disabled = false;
    }
  }

  function discardCandidate() {
    candidate = null;
    renderStudioPreview();
    el('iconStudioApply')?.classList.add('hidden');
    el('iconStudioDiscard')?.classList.add('hidden');
    el('iconStudioChoose')?.classList.remove('hidden');
    const slot = SLOT_BY_KEY.get(selectedKey);
    setStatus(slot ? `Discarded the preview. ${slot.label} still shows its previous icon.` : 'Preview discarded.');
  }

  async function resetSlot() {
    const slot = SLOT_BY_KEY.get(selectedKey);
    if (!slot) return;
    if (!pack[slot.key]) return;
    if (!guardAdmin('reset')) return;
    if (!window.confirm(`Reset “${slot.label}” to its built-in default icon for every account?`)) return;
    try {
      setStatus(`Resetting ${slot.label}…`);
      const result = await rpcSaveIcon(slot.key, '');
      commitSlotLocally(slot.key, '', result.revision);
      buildStudioGrid();
      selectSlot(slot.key);
      updateSyncChip();
      setStatus(`${slot.label} reset to the default icon for every account.`);
      toast(`${slot.label} icon reset to default.`, false);
    } catch (error) {
      console.error('Icon reset failed:', error);
      setStatus(error.message || 'The icon could not be reset.');
      toast(error.message || 'The icon could not be reset.', true);
    }
  }

  async function resetAll() {
    if (!guardAdmin('reset all')) return;
    const count = Object.keys(pack).length;
    if (!count) { toast('Every icon already uses its built-in default.', false); return; }
    if (!window.confirm(`Reset ALL ${count} customized icon${count === 1 ? '' : 's'} to the built-in defaults for every account? This cannot be undone.`)) return;
    try {
      setStatus('Resetting the whole icon pack…');
      const { data, error } = await client().rpc('lso_reset_all_icons', { p_token: sessionToken() });
      if (error) throw new Error(error.message || 'The shared database rejected the reset.');
      if (!data?.ok) throw new Error('The shared database did not confirm the reset.');
      pack = {};
      if (Number(data.revision) > 0) revision = Number(data.revision);
      writeCache();
      applyAll();
      candidate = null;
      buildStudioGrid();
      selectSlot(selectedKey);
      updateSyncChip();
      setStatus('Every icon was reset to the built-in defaults across the entire website.');
      toast('All icons reset to defaults for every account.', false);
    } catch (error) {
      console.error('Icon pack reset failed:', error);
      setStatus(error.message || 'The icon pack could not be reset.');
      toast(error.message || 'The icon pack could not be reset.', true);
    }
  }

  // --- Legacy per-device icons (V122) ---------------------------------------
  // The old customizer stored icons per device only. The centralized pack
  // replaces it, so those keys are removed once to prevent two different
  // designs fighting over the same dock icons.
  function cleanLegacyIcons() {
    try {
      if (localStorage.getItem(LEGACY_CLEAN_KEY) === '1') return;
      const doomed = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key && key.startsWith(LEGACY_PREFIX)) doomed.push(key);
      }
      doomed.forEach((key) => localStorage.removeItem(key));
      localStorage.setItem(LEGACY_CLEAN_KEY, '1');
    } catch { /* storage can be blocked; the pack still applies */ }
  }

  // --- Topbar launcher & popover ---------------------------------------------
  function setPopover(openState) {
    const popover = el('iconStudioPopover');
    const launcher = el('iconStudioLauncher');
    if (!popover || !launcher) return;
    popover.classList.toggle('hidden', !openState);
    launcher.setAttribute('aria-expanded', String(openState));
    if (openState) {
      refreshStudioGridThumbs();
      updateSyncChip();
      const slot = SLOT_BY_KEY.get(selectedKey);
      if (slot) setStatus(`${slot.label} selected. Upload a picture, preview it, then apply it to every account.`);
    }
  }

  function setupLauncher() {
    const launcher = el('iconStudioLauncher');
    const popover = el('iconStudioPopover');
    if (!launcher || !popover) return;
    launcher.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!isAdmin()) {
        toast('Only the Administrator account can change the shared icon pack.', true);
        return;
      }
      setPopover(popover.classList.contains('hidden'));
    });
    // Close on outside click (mirrors the notification popover behavior).
    document.addEventListener('click', (event) => {
      if (popover.classList.contains('hidden')) return;
      if (popover.contains(event.target) || launcher.contains(event.target)) return;
      setPopover(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !popover.classList.contains('hidden')) {
        setPopover(false);
        launcher.focus();
      }
    });
  }

  // --- Boot ------------------------------------------------------------------
  function initialize() {
    if (initialized) return;
    initialized = true;
    cleanLegacyIcons();
    captureDefaults();
    const cached = readCache();
    if (cached) {
      revision = cached.revision;
      pack = {};
      SLOT_KEYS.forEach((key) => {
        const data = cached.slots?.[key];
        if (data && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(data)) pack[key] = data;
      });
    }
    applyAll();
    buildStudioGrid();
    selectSlot(selectedKey);
    updateSyncChip();

    el('iconStudioChoose')?.addEventListener('click', () => {
      if (!isAdmin()) { toast('Only the Administrator account can change the shared icon pack.', true); return; }
      el('iconStudioInput')?.click();
    });
    el('iconStudioInput')?.addEventListener('change', handleUpload);
    el('iconStudioApply')?.addEventListener('click', applyCandidate);
    el('iconStudioDiscard')?.addEventListener('click', discardCandidate);
    el('iconStudioReset')?.addEventListener('click', resetSlot);
    el('iconStudioResetAll')?.addEventListener('click', resetAll);
    setupLauncher();

    // Keep every slot in sync with re-renders done by other modules.
    setInterval(() => { if (!document.hidden) sweep(); }, SWEEP_MS);

    // Cross-tab consistency within the same browser.
    window.addEventListener('storage', (event) => {
      if (event.key !== CACHE_KEY) return;
      const cached = readCache();
      if (!cached) return;
      if (cached.revision !== revision) {
        revision = cached.revision;
        pack = cached.slots || {};
        applyAll();
        if (isAdmin()) refreshStudioGridThumbs();
      }
    });

    // When the shared database state refreshes, take the chance to check the
    // icon revision too (throttled inside checkForUpdates).
    ['lso:cloud-loaded', 'lso:cloud-state-changed', 'lso:cloud-saved'].forEach((name) => {
      window.addEventListener(name, () => { if (!document.hidden) queueCheck(); });
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) queueCheck();
    });
    window.addEventListener('online', () => queueCheck(true));

    // First check (the Supabase client exists as soon as cloud.js loaded).
    subscribeRealtime();
    queueCheck(true);
  }

  window.LSOIconStudio = {
    applyAll,
    refresh: () => queueCheck(true),
    sweep,
    registry: ALL_SLOTS
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
  } else {
    initialize();
  }
})();
