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
      settingsBtn.setAttribute('aria-label', 'Open Settings');
      settingsBtn.title = 'Open Settings (API key & library URLs)';
      settingsBtn.textContent = '⚙';
      settingsBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS' });
      });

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
        'Highlight a book title on any page (or type one below) to check availability across your configured local libraries and Libby.';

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
        'While this sidebar is open, highlighted text appears here instead of a page popup. Drag the left edge to resize, or click ⚙ to configure.';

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
        if (!event.isTrusted) {
          return;
        }
        event.stopPropagation();
        triggerSearch();
      });

      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && event.isTrusted) {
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

      inner.append(topBar, desc, searchCard, resultCard);
      drawer.append(resizeHandle, inner);
      document.body.appendChild(drawer);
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

    const input = drawer.querySelector('.lf-drawer-input');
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
    const checkBtn = drawer.querySelector('.lf-drawer-btn');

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
    const checkBtn = drawer.querySelector('.lf-drawer-btn');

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
      if (!event.isTrusted) {
        return;
      }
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
