(() => {
  if (window.__libraryFinderInjected) {
    return;
  }
  window.__libraryFinderInjected = true;

  const MODAL_ID = 'library-finder-modal';
  const DRAWER_ID = 'library-finder-drawer';
  const MODAL_WIDTH = 290;
  const DEFAULT_DRAWER_WIDTH = 340;
  const MIN_DRAWER_WIDTH = 220;
  const MAX_DRAWER_WIDTH = 680;
  const MIN_TITLE_LENGTH = 2;
  const MAX_TITLE_LENGTH = 200;

  let activeRequestId = 0;
  let savedDrawerWidth = DEFAULT_DRAWER_WIDTH;

  if (chrome.storage?.local) {
    chrome.storage.local.get(['drawerWidth'], (data) => {
      if (typeof data?.drawerWidth === 'number') {
        savedDrawerWidth = clampDrawerWidth(data.drawerWidth);
      }
    });
  }

  function clampDrawerWidth(width) {
    const maxAllowed = Math.min(MAX_DRAWER_WIDTH, Math.max(MIN_DRAWER_WIDTH, window.innerWidth - 40));
    return Math.max(MIN_DRAWER_WIDTH, Math.min(width, maxAllowed));
  }

  function cleanTitle(rawTitle) {
    if (!rawTitle) {
      return '';
    }

    return rawTitle
      .replace(/\s+/g, ' ')
      .replace(/[\u2018\u2019\u201C\u201D"'\[\](){}<>]+/g, '')
      .trim();
  }

  function isEditableTarget(target) {
    if (!target || !(target instanceof Element)) {
      return false;
    }

    return Boolean(
      target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
    );
  }

  function getSelectedTextAndRange() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return null;
    }

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const rawText = selection.toString();
    const text = cleanTitle(rawText);

    if (!text || text.length < MIN_TITLE_LENGTH || text.length > MAX_TITLE_LENGTH) {
      return null;
    }

    // Document-relative coordinates match position: absolute so the popup follows the text on scroll
    return {
      text,
      x: rect.left + window.scrollX,
      y: rect.bottom + window.scrollY,
    };
  }

  function isDrawerOpen() {
    return Boolean(document.getElementById(DRAWER_ID));
  }

  function removeModal() {
    const existing = document.getElementById(MODAL_ID);
    if (existing) {
      existing.remove();
    }
  }

  function removeDrawer() {
    const existing = document.getElementById(DRAWER_ID);
    if (existing) {
      existing.remove();
    }
  }

  function buildStatusList({ sources, sunnyvale, redwood_city, libby }) {
    const rows = Array.isArray(sources) && sources.length > 0
      ? sources.map((item) => ({
          label: item.label || item.id,
          data: item,
        }))
      : [
          { label: 'Sunnyvale', data: sunnyvale },
          { label: 'Redwood City', data: redwood_city },
          { label: 'Libby', data: libby },
        ];

    const list = document.createElement('div');
    list.className = 'lf-list';

    rows.forEach(({ label, data }) => {
      const available = Boolean(data?.available);
      const statusText = data?.status || (available ? 'Yes' : 'No');

      const row = document.createElement('div');
      row.className = 'lf-row';

      const name = document.createElement('span');
      name.className = 'lf-label';
      name.textContent = label;

      const badge = document.createElement('span');
      badge.className = `lf-badge ${available ? 'lf-yes' : 'lf-no'}`;
      badge.textContent = statusText;

      row.append(name, badge);
      list.appendChild(row);
    });

    return list;
  }

  /* ---------- Settings Helpers ---------- */

  function formatLibrariesForTextarea(libraries) {
    if (!Array.isArray(libraries) || libraries.length === 0) {
      return '';
    }
    return libraries
      .map((lib) => {
        let fullUrl = lib.searchUrl || '';
        if (fullUrl && lib.extraParams && Object.keys(lib.extraParams).length > 0) {
          try {
            const u = new URL(fullUrl);
            for (const [k, v] of Object.entries(lib.extraParams)) {
              u.searchParams.set(k, String(v));
            }
            fullUrl = u.toString();
          } catch {
            // Keep raw URL
          }
        }
        return `${lib.label || lib.id || 'Library'} | ${fullUrl}`;
      })
      .join('\n');
  }

  function parseLibrariesFromTextarea(text) {
    return String(text || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, idx) => {
        let label = '';
        let rawUrl = line;

        if (line.includes('|')) {
          const [left, ...rest] = line.split('|');
          label = left.trim();
          rawUrl = rest.join('|').trim();
        }

        let searchUrl = rawUrl;
        const extraParams = {};
        try {
          const parsed = new URL(rawUrl);
          searchUrl = `${parsed.origin}${parsed.pathname}`;
          parsed.searchParams.forEach((value, key) => {
            if (!['query', 'searchType', 'f_FORMAT'].includes(key)) {
              extraParams[key] = value;
            }
          });
          if (!label) {
            label = parsed.hostname.split('.')[0].replace(/[-_]+/g, ' ');
            label = label.charAt(0).toUpperCase() + label.slice(1);
          }
        } catch {
          if (!label) {
            label = `Library ${idx + 1}`;
          }
        }

        const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '_') || `library_${idx + 1}`;
        return { id, label, searchUrl, extraParams };
      });
  }

  function parseLibbyFromTextarea(text) {
    return String(text || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }

  function loadSettingsIntoDrawer(drawer, { autoOpenIfMissingKey = false } = {}) {
    chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (response) => {
      if (chrome.runtime.lastError || !response?.ok) {
        return;
      }

      const settings = response.settings || {};
      const modeSelect = drawer.querySelector('.lf-settings-mode');
      const backendUrlInput = drawer.querySelector('.lf-settings-backend-url');
      const keyInput = drawer.querySelector('.lf-settings-key');
      const libsInput = drawer.querySelector('.lf-settings-libs');
      const libbyInput = drawer.querySelector('.lf-settings-libby');
      const settingsCard = drawer.querySelector('.lf-settings-card');

      const mode = settings.mode === 'backend' ? 'backend' : 'browser';
      if (modeSelect) modeSelect.value = mode;
      if (backendUrlInput) backendUrlInput.value = settings.backendUrl || 'http://127.0.0.1:8000';
      if (keyInput) keyInput.value = settings.openrouterApiKey || '';
      if (libsInput) libsInput.value = formatLibrariesForTextarea(settings.libraries);
      if (libbyInput) libbyInput.value = (settings.libbyUrls || []).join('\n');

      updateSettingsModeVisibility(drawer, mode);

      if (autoOpenIfMissingKey && mode === 'browser' && !settings.openrouterApiKey && settingsCard) {
        settingsCard.classList.remove('lf-hidden');
      }
    });
  }

  function updateSettingsModeVisibility(drawer, mode) {
    const browserSection = drawer.querySelector('.lf-settings-browser-fields');
    const backendSection = drawer.querySelector('.lf-settings-backend-fields');
    if (browserSection) {
      browserSection.classList.toggle('lf-hidden', mode === 'backend');
    }
    if (backendSection) {
      backendSection.classList.toggle('lf-hidden', mode !== 'backend');
    }
  }

  /* ---------- Resizable Side Drawer ---------- */

  function openDrawer({ initialTitle = '', autoCheck = false } = {}) {
    removeModal();

    let drawer = document.getElementById(DRAWER_ID);
    if (!drawer) {
      drawer = document.createElement('aside');
      drawer.id = DRAWER_ID;
      drawer.style.width = `${clampDrawerWidth(savedDrawerWidth)}px`;

      const resizeHandle = document.createElement('div');
      resizeHandle.className = 'lf-resize-handle';
      resizeHandle.title = 'Drag to resize';

      resizeHandle.addEventListener('mousedown', (event) => {
        event.preventDefault();
        event.stopPropagation();

        drawer.classList.add('lf-resizing');
        const prevUserSelect = document.body.style.userSelect;
        document.body.style.userSelect = 'none';

        const onMouseMove = (moveEvent) => {
          const nextWidth = clampDrawerWidth(window.innerWidth - moveEvent.clientX);
          drawer.style.width = `${nextWidth}px`;
          savedDrawerWidth = nextWidth;
        };

        const onMouseUp = () => {
          drawer.classList.remove('lf-resizing');
          document.body.style.userSelect = prevUserSelect;
          window.removeEventListener('mousemove', onMouseMove);
          window.removeEventListener('mouseup', onMouseUp);

          if (chrome.storage?.local) {
            chrome.storage.local.set({ drawerWidth: savedDrawerWidth });
          }
        };

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
      });

      const inner = document.createElement('div');
      inner.className = 'lf-drawer-inner';

      const topBar = document.createElement('div');
      topBar.className = 'lf-drawer-topbar';

      const heading = document.createElement('div');
      heading.className = 'lf-drawer-heading';
      heading.textContent = 'Library Finder';

      const topActions = document.createElement('div');
      topActions.className = 'lf-drawer-actions';

      const settingsBtn = document.createElement('button');
      settingsBtn.type = 'button';
      settingsBtn.className = 'lf-icon-btn';
      settingsBtn.setAttribute('aria-label', 'Settings');
      settingsBtn.title = 'Settings (API key & library URLs)';
      settingsBtn.textContent = '⚙';

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'lf-close';
      closeBtn.setAttribute('aria-label', 'Close sidebar');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        removeDrawer();
      });

      topActions.append(settingsBtn, closeBtn);
      topBar.append(heading, topActions);

      const desc = document.createElement('p');
      desc.className = 'lf-drawer-desc';
      desc.textContent =
        'Highlight a book title on any page (or type one below) to check availability across your configured local libraries and Libby — right in your browser.';

      /* Settings Card */
      const settingsCard = document.createElement('div');
      settingsCard.className = 'lf-drawer-card lf-settings-card lf-hidden';

      const settingsHeader = document.createElement('div');
      settingsHeader.className = 'lf-header-row';

      const settingsTitle = document.createElement('div');
      settingsTitle.className = 'lf-header';
      settingsTitle.textContent = 'Settings (Synced to Chrome)';

      const closeSettingsBtn = document.createElement('button');
      closeSettingsBtn.type = 'button';
      closeSettingsBtn.className = 'lf-close';
      closeSettingsBtn.setAttribute('aria-label', 'Close settings');
      closeSettingsBtn.textContent = '×';
      closeSettingsBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        settingsCard.classList.add('lf-hidden');
      });

      settingsHeader.append(settingsTitle, closeSettingsBtn);

      const modeLabel = document.createElement('label');
      modeLabel.className = 'lf-drawer-label';
      modeLabel.textContent = 'Search Mode';

      const modeSelect = document.createElement('select');
      modeSelect.className = 'lf-drawer-input lf-settings-mode';

      const optBrowser = document.createElement('option');
      optBrowser.value = 'browser';
      optBrowser.textContent = 'Browser-only (no backend)';

      const optBackend = document.createElement('option');
      optBackend.value = 'backend';
      optBackend.textContent = 'Local FastAPI backend';

      modeSelect.append(optBrowser, optBackend);
      modeSelect.addEventListener('change', () => {
        updateSettingsModeVisibility(drawer, modeSelect.value);
      });

      const backendFields = document.createElement('div');
      backendFields.className = 'lf-settings-group lf-settings-backend-fields lf-hidden';

      const backendUrlLabel = document.createElement('label');
      backendUrlLabel.className = 'lf-drawer-label';
      backendUrlLabel.textContent = 'Backend URL';

      const backendUrlInput = document.createElement('input');
      backendUrlInput.type = 'text';
      backendUrlInput.className = 'lf-drawer-input lf-settings-backend-url';
      backendUrlInput.placeholder = 'http://127.0.0.1:8000';
      backendUrlInput.value = 'http://127.0.0.1:8000';

      const backendNote = document.createElement('div');
      backendNote.className = 'lf-drawer-hint';
      backendNote.textContent =
        'Uses your local FastAPI server (.env + libraries.json) so your API key stays off Chrome.';

      backendFields.append(backendUrlLabel, backendUrlInput, backendNote);

      const browserFields = document.createElement('div');
      browserFields.className = 'lf-settings-group lf-settings-browser-fields';

      const keyLabel = document.createElement('label');
      keyLabel.className = 'lf-drawer-label';
      keyLabel.textContent = 'OpenRouter API Key';

      const keyInput = document.createElement('input');
      keyInput.type = 'password';
      keyInput.className = 'lf-drawer-input lf-settings-key';
      keyInput.placeholder = 'sk-or-v1-...';
      keyInput.autocomplete = 'off';

      const libsLabel = document.createElement('label');
      libsLabel.className = 'lf-drawer-label';
      libsLabel.textContent = 'Local Libraries (Label | BiblioCommons URL, one per line)';

      const libsInput = document.createElement('textarea');
      libsInput.className = 'lf-drawer-textarea lf-settings-libs';
      libsInput.rows = 3;
      libsInput.placeholder = 'Sunnyvale | https://sunnyvale.bibliocommons.com/v2/search';

      const libbyLabel = document.createElement('label');
      libbyLabel.className = 'lf-drawer-label';
      libbyLabel.textContent = 'Libby Search URLs (one per line)';

      const libbyInput = document.createElement('textarea');
      libbyInput.className = 'lf-drawer-textarea lf-settings-libby';
      libbyInput.rows = 3;
      libbyInput.placeholder = 'https://libbyapp.com/search/sunnyvale/search/books';

      browserFields.append(keyLabel, keyInput, libsLabel, libsInput, libbyLabel, libbyInput);

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'lf-drawer-btn';
      saveBtn.textContent = 'Save settings';

      const saveStatus = document.createElement('div');
      saveStatus.className = 'lf-settings-status';

      saveBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        saveBtn.disabled = true;
        saveStatus.textContent = 'Saving…';

        const payload = {
          mode: modeSelect.value,
          backendUrl: backendUrlInput.value.trim() || 'http://127.0.0.1:8000',
          openrouterApiKey: keyInput.value.trim(),
          libraries: parseLibrariesFromTextarea(libsInput.value),
          libbyUrls: parseLibbyFromTextarea(libbyInput.value),
        };

        chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: payload }, (response) => {
          saveBtn.disabled = false;
          if (chrome.runtime.lastError || !response?.ok) {
            saveStatus.textContent = `Error: ${chrome.runtime.lastError?.message || response?.error || 'Could not save'}`;
            saveStatus.className = 'lf-settings-status lf-status-err';
            return;
          }

          saveStatus.textContent = 'Saved! Synced to your Chrome profile.';
          saveStatus.className = 'lf-settings-status lf-status-ok';
          setTimeout(() => {
            saveStatus.textContent = '';
          }, 3000);
        });
      });

      settingsCard.append(
        settingsHeader,
        modeLabel,
        modeSelect,
        backendFields,
        browserFields,
        saveBtn,
        saveStatus
      );

      settingsBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const willShow = settingsCard.classList.contains('lf-hidden');
        settingsCard.classList.toggle('lf-hidden');
        if (willShow) {
          loadSettingsIntoDrawer(drawer);
        }
      });

      /* Search Card */
      const searchCard = document.createElement('div');
      searchCard.className = 'lf-drawer-card';

      const label = document.createElement('label');
      label.className = 'lf-drawer-label';
      label.textContent = 'Book title';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'lf-drawer-input';
      input.placeholder = 'Highlight text on a page or type a title…';
      input.autocomplete = 'off';

      const checkBtn = document.createElement('button');
      checkBtn.type = 'button';
      checkBtn.className = 'lf-drawer-btn';
      checkBtn.textContent = 'Check availability';

      const hint = document.createElement('div');
      hint.className = 'lf-drawer-hint';
      hint.textContent =
        'While this sidebar is open, highlighted text appears here instead of a page popup. Drag the left edge to resize.';

      const triggerSearch = () => {
        const title = cleanTitle(input.value);
        if (!title) {
          input.focus();
          return;
        }
        input.value = title;
        startBookCheck(title, null);
      };

      checkBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        triggerSearch();
      });

      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          triggerSearch();
        }
      });

      searchCard.append(label, input, checkBtn, hint);

      /* Result Card */
      const resultCard = document.createElement('div');
      resultCard.className = 'lf-drawer-card lf-drawer-result lf-hidden';

      const resultHeader = document.createElement('div');
      resultHeader.className = 'lf-header-row';

      const resultHeading = document.createElement('div');
      resultHeading.className = 'lf-header';
      resultHeading.textContent = 'Library availability';

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'lf-close';
      clearBtn.setAttribute('aria-label', 'Clear result');
      clearBtn.textContent = '×';
      clearBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        activeRequestId += 1;
        resultCard.classList.add('lf-hidden');
        checkBtn.disabled = false;
      });

      resultHeader.append(resultHeading, clearBtn);

      const resultTitle = document.createElement('div');
      resultTitle.className = 'lf-title';

      const resultBody = document.createElement('div');
      resultBody.className = 'lf-drawer-result-body';

      resultCard.append(resultHeader, resultTitle, resultBody);

      inner.append(topBar, desc, settingsCard, searchCard, resultCard);
      drawer.append(resizeHandle, inner);
      document.body.appendChild(drawer);

      loadSettingsIntoDrawer(drawer, { autoOpenIfMissingKey: true });
    }

    if (initialTitle) {
      setDrawerSelection(initialTitle);
      if (autoCheck) {
        startBookCheck(initialTitle, null);
      }
    }

    return drawer;
  }

  function setDrawerSelection(title) {
    const drawer = document.getElementById(DRAWER_ID);
    if (!drawer) {
      return;
    }

    const input = drawer.querySelector('.lf-drawer-card:not(.lf-settings-card) .lf-drawer-input');
    const hint = drawer.querySelector('.lf-drawer-hint');
    if (input) {
      input.value = title;
    }
    if (hint) {
      hint.textContent = 'Selected from page — click "Check availability" to search.';
    }
  }

  function showDrawerLoading(title) {
    const drawer = openDrawer({ initialTitle: title });
    const resultCard = drawer.querySelector('.lf-drawer-result');
    const resultTitle = drawer.querySelector('.lf-drawer-result .lf-title');
    const resultBody = drawer.querySelector('.lf-drawer-result-body');
    const checkBtn = drawer.querySelector('.lf-drawer-card:not(.lf-settings-card) .lf-drawer-btn');

    resultCard.classList.remove('lf-hidden');
    resultTitle.textContent = title || 'Unknown title';
    resultBody.innerHTML = '';

    const loading = document.createElement('div');
    loading.className = 'lf-loading';
    loading.textContent = 'Checking library & Libby availability…';
    resultBody.appendChild(loading);

    if (checkBtn) {
      checkBtn.disabled = true;
    }
  }

  function showDrawerResult({ title, sources, sunnyvale, redwood_city, libby, error }) {
    const drawer = openDrawer({ initialTitle: title });
    const resultCard = drawer.querySelector('.lf-drawer-result');
    const resultTitle = drawer.querySelector('.lf-drawer-result .lf-title');
    const resultBody = drawer.querySelector('.lf-drawer-result-body');
    const checkBtn = drawer.querySelector('.lf-drawer-card:not(.lf-settings-card) .lf-drawer-btn');

    resultCard.classList.remove('lf-hidden');
    resultTitle.textContent = title || 'Unknown title';
    resultBody.innerHTML = '';

    if (error) {
      const errBox = document.createElement('div');
      errBox.className = 'lf-error';
      errBox.textContent = `Error: ${error}`;
      resultBody.appendChild(errBox);
    } else {
      resultBody.appendChild(buildStatusList({ sources, sunnyvale, redwood_city, libby }));
    }

    if (checkBtn) {
      checkBtn.disabled = false;
    }
  }

  /* ---------- Anchored Inline Popup ---------- */

  function positionModal(modal, selectionInfo, width) {
    const padding = 12;
    const docWidth = Math.max(document.documentElement.scrollWidth, window.innerWidth);
    const rawX = selectionInfo?.x ?? window.scrollX + 24;
    const rawY = (selectionInfo?.y ?? window.scrollY + 24) + 8;

    const maxX = Math.max(padding, docWidth - width - padding);
    const clampedX = Math.max(padding, Math.min(rawX, maxX));

    modal.style.left = `${clampedX}px`;
    modal.style.top = `${Math.max(padding, rawY)}px`;
  }

  function createCloseButton() {
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'lf-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      removeModal();
    });
    return closeBtn;
  }

  function createModalContainer(selectionInfo, { compact = false } = {}) {
    removeModal();

    const modal = document.createElement('div');
    modal.id = MODAL_ID;
    if (compact) {
      modal.className = 'lf-compact';
    }

    const width = compact ? 220 : MODAL_WIDTH;
    if (!compact) {
      modal.style.width = `${width}px`;
    }
    positionModal(modal, selectionInfo, width);

    return modal;
  }

  function appendHeader(modal) {
    const headerRow = document.createElement('div');
    headerRow.className = 'lf-header-row';

    const statusHeader = document.createElement('div');
    statusHeader.className = 'lf-header';
    statusHeader.textContent = 'Library availability';

    headerRow.append(statusHeader, createCloseButton());
    modal.appendChild(headerRow);
  }

  function showConfirmPrompt(title, selectionInfo) {
    const modal = createModalContainer(selectionInfo, { compact: true });

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'lf-confirm-btn';
    confirmBtn.textContent = 'Check library availability';
    confirmBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      startBookCheck(title, selectionInfo);
    });

    modal.append(confirmBtn, createCloseButton());
    document.body.appendChild(modal);
  }

  function showLoadingModal(title, selectionInfo) {
    if (isDrawerOpen()) {
      showDrawerLoading(title);
      return;
    }

    const modal = createModalContainer(selectionInfo);
    appendHeader(modal);

    const modalTitle = document.createElement('div');
    modalTitle.className = 'lf-title';
    modalTitle.textContent = title || 'Unknown title';

    const loading = document.createElement('div');
    loading.className = 'lf-loading';
    loading.textContent = 'Checking library & Libby availability…';

    modal.append(modalTitle, loading);
    document.body.appendChild(modal);
  }

  function showResultModal({ title, sources, sunnyvale, redwood_city, libby, error, selectionInfo }) {
    if (isDrawerOpen()) {
      showDrawerResult({ title, sources, sunnyvale, redwood_city, libby, error });
      return;
    }

    const modal = createModalContainer(selectionInfo);
    appendHeader(modal);

    const modalTitle = document.createElement('div');
    modalTitle.className = 'lf-title';
    modalTitle.textContent = title || 'Unknown title';

    modal.appendChild(modalTitle);

    if (error) {
      const errBox = document.createElement('div');
      errBox.className = 'lf-error';
      errBox.textContent = `Error: ${error}`;
      modal.appendChild(errBox);
    } else {
      modal.appendChild(buildStatusList({ sources, sunnyvale, redwood_city, libby }));
    }

    document.body.appendChild(modal);
  }

  function startBookCheck(title, anchor) {
    const requestId = ++activeRequestId;
    showLoadingModal(title, anchor);

    chrome.runtime.sendMessage(
      {
        type: 'CHECK_BOOK',
        title,
        selectionInfo: anchor,
      },
      (response) => {
        if (requestId !== activeRequestId) {
          return;
        }

        if (chrome.runtime.lastError) {
          showResultModal({
            title,
            error: chrome.runtime.lastError.message,
            selectionInfo: anchor,
          });
          return;
        }

        if (!response || !response.ok) {
          showResultModal({
            title,
            error: response?.error || 'Availability check failed. Check your API key in Settings.',
            selectionInfo: anchor,
          });
          return;
        }

        showResultModal({
          ...response.result,
          selectionInfo: anchor,
        });
      }
    );
  }

  function handleSelection() {
    const selectionInfo = getSelectedTextAndRange();
    if (!selectionInfo) {
      return;
    }

    if (isDrawerOpen()) {
      removeModal();
      setDrawerSelection(selectionInfo.text);
      return;
    }

    const anchor = { x: selectionInfo.x, y: selectionInfo.y };
    showConfirmPrompt(selectionInfo.text, anchor);
  }

  document.addEventListener('mouseup', (event) => {
    if (event.button !== 0) {
      return;
    }

    const target = event.target;
    if (target instanceof Element && (target.closest(`#${MODAL_ID}`) || target.closest(`#${DRAWER_ID}`))) {
      return;
    }

    if (isEditableTarget(target)) {
      return;
    }

    setTimeout(() => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.toString().trim()) {
        return;
      }
      handleSelection();
    }, 10);
  });

  document.addEventListener('mousedown', (event) => {
    const modal = document.getElementById(MODAL_ID);
    if (modal && event.target instanceof Node && !modal.contains(event.target)) {
      removeModal();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      removeModal();
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'PING') {
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'GET_SELECTION') {
      sendResponse({ selection: getSelectedTextAndRange() });
      return false;
    }

    if (message.type === 'TOGGLE_DRAWER') {
      const selection = getSelectedTextAndRange();
      if (isDrawerOpen()) {
        if (selection?.text) {
          startBookCheck(selection.text, null);
        } else {
          removeDrawer();
        }
      } else {
        openDrawer({
          initialTitle: selection?.text || '',
          autoCheck: Boolean(selection?.text),
        });
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'SHOW_BOOK_LOADING') {
      activeRequestId += 1;
      showLoadingModal(message.title, message.selectionInfo);
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'SHOW_BOOK_RESULT') {
      showResultModal({
        ...message.result,
        selectionInfo: message.selectionInfo,
      });
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'SHOW_BOOK_ERROR') {
      showResultModal({
        title: message.title,
        error: message.error,
        selectionInfo: message.selectionInfo,
      });
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();
