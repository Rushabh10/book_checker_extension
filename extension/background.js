const OPENROUTER_URL = 'https://openrouter.ai/api/alpha/decisions';
const DEFAULT_MODEL = 'typesafe/jev-1.13';
const SEARCH_FORMAT_FILTER = 'BK';
const TAB_LOAD_TIMEOUT_MS = 30000;
const SPA_RENDER_WAIT_MS = 2500;
const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8000';

const DEFAULT_SETTINGS = {
  mode: 'browser',
  backendUrl: DEFAULT_BACKEND_URL,
  openrouterApiKey: '',
  libraries: [
    {
      id: 'my_library',
      label: 'Sunnyvale',
      searchUrl: 'https://sunnyvale.bibliocommons.com/v2/search',
      extraParams: {},
    },
  ],
  libbyUrls: [
    'https://libbyapp.com/search/sunnyvale/search/books',
  ],
};

function cleanTitle(rawTitle) {
  if (!rawTitle) {
    return '';
  }

  return String(rawTitle)
    .replace(/\s+/g, ' ')
    .replace(/[\u2018\u2019\u201C\u201D"'\[\](){}<>]+/g, '')
    .trim();
}

function storageGet(area, keys) {
  return new Promise((resolve) => {
    if (!area) {
      resolve({});
      return;
    }
    area.get(keys, (data) => {
      resolve(chrome.runtime.lastError ? {} : data || {});
    });
  });
}

function storageSet(area, obj) {
  return new Promise((resolve, reject) => {
    if (!area) {
      resolve();
      return;
    }
    area.set(obj, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}

function storageRemove(area, keys) {
  return new Promise((resolve) => {
    if (!area) {
      resolve();
      return;
    }
    area.remove(keys, () => resolve());
  });
}

async function getSettings() {
  const syncStore = chrome.storage?.sync || chrome.storage?.local;
  const localStore = chrome.storage?.local;

  const [syncData, localData] = await Promise.all([
    storageGet(syncStore, ['mode', 'backendUrl', 'libraries', 'libbyUrls', 'openrouterApiKey']),
    storageGet(localStore, ['openrouterApiKey']),
  ]);

  let apiKey = typeof localData?.openrouterApiKey === 'string' ? localData.openrouterApiKey.trim() : '';

  // One-time migration: move any legacy API key out of chrome.storage.sync into chrome.storage.local
  const legacySyncKey =
    typeof syncData?.openrouterApiKey === 'string' ? syncData.openrouterApiKey.trim() : '';
  if (legacySyncKey) {
    if (!apiKey && localStore) {
      apiKey = legacySyncKey;
      await storageSet(localStore, { openrouterApiKey: apiKey });
    }
    if (chrome.storage?.sync) {
      await storageRemove(chrome.storage.sync, ['openrouterApiKey']);
    }
  }

  return {
    mode: syncData?.mode === 'backend' ? 'backend' : 'browser',
    backendUrl:
      typeof syncData?.backendUrl === 'string' && syncData.backendUrl.trim()
        ? syncData.backendUrl.trim().replace(/\/+$/, '')
        : DEFAULT_BACKEND_URL,
    openrouterApiKey: apiKey,
    libraries: Array.isArray(syncData?.libraries) ? syncData.libraries : DEFAULT_SETTINGS.libraries,
    libbyUrls: Array.isArray(syncData?.libbyUrls) ? syncData.libbyUrls : DEFAULT_SETTINGS.libbyUrls,
  };
}

function assertAllowedUrl(rawUrl, allowedProtocols) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(`Disallowed URL scheme (${parsed.protocol}) for ${rawUrl}`);
  }
  return parsed.toString();
}

function isExtensionPageSender(sender) {
  const allowedPrefix = `chrome-extension://${chrome.runtime.id}/`;
  return (
    sender?.id === chrome.runtime.id &&
    typeof sender.url === 'string' &&
    sender.url.startsWith(allowedPrefix)
  );
}

async function saveSettings(settings) {
  const syncStore = chrome.storage?.sync || chrome.storage?.local;
  const localStore = chrome.storage?.local;
  if (!syncStore || !localStore) {
    throw new Error('Chrome storage is unavailable');
  }

  const rawBackendUrl =
    String(settings?.backendUrl || DEFAULT_BACKEND_URL)
      .trim()
      .replace(/\/+$/, '') || DEFAULT_BACKEND_URL;
  assertAllowedUrl(rawBackendUrl, ['http:', 'https:']);

  const validatedLibraries = Array.isArray(settings?.libraries)
    ? settings.libraries
        .filter((lib) => lib && lib.searchUrl && String(lib.searchUrl).trim())
        .map((lib, idx) => {
          const searchUrl = String(lib.searchUrl).trim();
          assertAllowedUrl(searchUrl, ['https:']);
          const label = String(lib.label || '').trim() || `Library ${idx + 1}`;
          const id =
            String(lib.id || '')
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9_]+/g, '_') ||
            label.toLowerCase().replace(/[^a-z0-9_]+/g, '_') ||
            `library_${idx + 1}`;
          return {
            id,
            label,
            searchUrl,
            extraParams: lib.extraParams && typeof lib.extraParams === 'object' ? lib.extraParams : {},
          };
        })
    : [];

  const validatedLibbyUrls = Array.isArray(settings?.libbyUrls)
    ? settings.libbyUrls
        .map((u) => String(u || '').trim().replace(/\/+$/, ''))
        .filter(Boolean)
        .map((u) => {
          assertAllowedUrl(u, ['https:']);
          return u;
        })
    : [];

  const sanitizedSync = {
    mode: settings?.mode === 'backend' ? 'backend' : 'browser',
    backendUrl: rawBackendUrl,
    libraries: validatedLibraries,
    libbyUrls: validatedLibbyUrls,
  };

  const apiKey = String(settings?.openrouterApiKey || '').trim();

  await Promise.all([
    storageSet(syncStore, sanitizedSync),
    storageSet(localStore, { openrouterApiKey: apiKey }),
    chrome.storage?.sync ? storageRemove(chrome.storage.sync, ['openrouterApiKey']) : Promise.resolve(),
  ]);

  return {
    ...sanitizedSync,
    openrouterApiKey: apiKey,
  };
}

function buildLibrarySearchUrl(title, library) {
  const url = new URL(library.searchUrl);
  url.searchParams.set('query', title);
  url.searchParams.set('searchType', 'keyword');
  url.searchParams.set('f_FORMAT', SEARCH_FORMAT_FILTER);

  if (library.extraParams && typeof library.extraParams === 'object') {
    for (const [key, value] of Object.entries(library.extraParams)) {
      if (key && value !== undefined && value !== null && value !== '') {
        url.searchParams.set(key, String(value));
      }
    }
  }

  return url.toString();
}

function buildLibbySearchUrl(title, baseUrl) {
  const cleanBase = String(baseUrl).replace(/\/+$/, '');
  const encodedTitle = encodeURIComponent(title).replace(/%20/g, '+');
  return `${cleanBase}/query-${encodedTitle}/page-1`;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForTabComplete(tabId, timeoutMs = TAB_LOAD_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let finished = false;

    const cleanup = () => {
      if (finished) return;
      finished = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      clearTimeout(timer);
      resolve();
    };

    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        cleanup();
      }
    };

    const onRemoved = (removedTabId) => {
      if (removedTabId === tabId) {
        cleanup();
      }
    };

    const timer = setTimeout(cleanup, timeoutMs);

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);

    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError || !tab || tab.status === 'complete') {
        cleanup();
      }
    });
  });
}

async function fetchPageTextViaTab(url) {
  assertAllowedUrl(url, ['https:']);
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await waitForTabComplete(tab.id);
    await wait(SPA_RENDER_WAIT_MS);

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => (document.body ? document.body.innerText : ''),
    });

    return String(results?.[0]?.result || '');
  } finally {
    try {
      await chrome.tabs.remove(tab.id);
    } catch {
      // Tab may already be closed
    }
  }
}

function buildJevPayload(title, searchUrl, pageText, isLibby) {
  const truncatedText = pageText.slice(0, 25000);
  const siteBaseUrl = isLibby ? 'https://libbyapp.com/' : new URL(searchUrl).origin + '/';

  const availabilityInstructions = isLibby
    ? 'If the title appears in the results, is the book available to borrow from Libby according to the page text? Look for the Borrow action and treat Place Hold as not available. Do not click anything.'
    : 'If the title appears in the results, is the book available according to the page text?';

  return {
    model: DEFAULT_MODEL,
    state: {
      book: {
        title,
        site: siteBaseUrl,
        search_url: searchUrl,
        page_text: truncatedText,
      },
      book_text: `Title: ${title}\nSearch URL: ${searchUrl}\n\nPage text:\n${truncatedText}`,
    },
    questions: {
      book_title_appears_in_results: {
        type: 'noul',
        instructions:
          'Does the provided library results page show the target book title in the results? ' +
          'The page has already been filtered to physical books using the BK format filter. ' +
          'Use the exact requested title, even if minor punctuation differs.',
        criteria: {
          true: 'The exact or clearly matching title appears in the search results page.',
          false: 'The title does not appear in the results.',
        },
      },
      book_available: {
        type: 'noul',
        instructions: availabilityInstructions,
        criteria: {
          true: 'The page clearly shows the item as available or in stock.',
          false: 'The page does not show it as available, or it appears unavailable/checked out.',
        },
      },
    },
  };
}

async function evaluateBookWithJev(title, searchUrl, pageText, apiKey, isLibby) {
  const payload = buildJevPayload(title, searchUrl, pageText, isLibby);

  const response = await fetch(OPENROUTER_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'http://localhost',
      'X-Title': 'book-checker-extension',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`OpenRouter request failed (${response.status}): ${errText.slice(0, 200)}`);
  }

  const data = await response.json();
  const answers = data?.answers || {};
  const titlePresent = Number(answers?.book_title_appears_in_results?.noul ?? 0);
  const available = Number(answers?.book_available?.noul ?? 0);
  const finalAvailable = titlePresent >= 0.5 && available >= 0.5;

  return {
    available: finalAvailable,
    status: finalAvailable ? 'Yes' : 'No',
  };
}

async function checkPhysicalLibrary(title, library, apiKey) {
  const searchUrl = buildLibrarySearchUrl(title, library);
  const pageText = await fetchPageTextViaTab(searchUrl);
  const evaluation = await evaluateBookWithJev(title, searchUrl, pageText, apiKey, false);

  return {
    id: library.id,
    label: library.label,
    available: evaluation.available,
    status: evaluation.status,
  };
}

async function checkLibby(title, libbyUrls, apiKey) {
  // Check Libby libraries sequentially and stop early as soon as one is available to save tokens
  for (const baseUrl of libbyUrls) {
    const searchUrl = buildLibbySearchUrl(title, baseUrl);
    const pageText = await fetchPageTextViaTab(searchUrl);
    const evaluation = await evaluateBookWithJev(title, searchUrl, pageText, apiKey, true);
    if (evaluation.available) {
      return {
        id: 'libby',
        label: 'Libby',
        available: true,
        status: 'Yes',
      };
    }
  }

  return {
    id: 'libby',
    label: 'Libby',
    available: false,
    status: 'No',
  };
}

async function fetchBookStatusFromBackend(title, backendUrl) {
  const response = await fetch(`${backendUrl}/check`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ title }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Backend request failed (${response.status}): ${text.slice(0, 200)}`);
  }

  return response.json();
}

async function fetchBookStatus(title) {
  const settings = await getSettings();

  if (settings.mode === 'backend') {
    return fetchBookStatusFromBackend(title, settings.backendUrl);
  }

  if (!settings.openrouterApiKey) {
    throw new Error('OpenRouter API key not set. Click the Library Finder icon → ⚙ Settings to add your key (or switch to Local FastAPI mode).');
  }

  const hasLibraries = settings.libraries.length > 0;
  const hasLibby = settings.libbyUrls.length > 0;
  if (!hasLibraries && !hasLibby) {
    throw new Error('No library or Libby URLs configured. Click the Library Finder icon → ⚙ Settings.');
  }

  const tasks = settings.libraries.map((lib) =>
    checkPhysicalLibrary(title, lib, settings.openrouterApiKey)
  );

  if (hasLibby) {
    tasks.push(checkLibby(title, settings.libbyUrls, settings.openrouterApiKey));
  }

  const sources = await Promise.all(tasks);
  return { title, sources };
}

async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'PING' });
    return true;
  } catch {
    try {
      await chrome.scripting.insertCSS({
        target: { tabId },
        files: ['modal.css'],
      });
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js'],
      });
      return true;
    } catch (error) {
      console.error('Could not inject content script into tab:', error);
      return false;
    }
  }
}

async function sendToTab(tabId, message) {
  const ready = await ensureContentScript(tabId);
  if (!ready) {
    return null;
  }

  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    console.error('Failed to send message to tab:', error);
    return null;
  }
}

async function readSelectionFromTab(tabId) {
  const response = await sendToTab(tabId, { type: 'GET_SELECTION' });
  return response?.selection ?? null;
}

async function runCheckForTab(tabId, title, selectionInfo) {
  const cleaned = cleanTitle(title);
  if (!cleaned) {
    return;
  }

  const anchor = selectionInfo || { x: 24, y: 24 };

  await sendToTab(tabId, {
    type: 'SHOW_BOOK_LOADING',
    title: cleaned,
    selectionInfo: anchor,
  });

  try {
    const result = await fetchBookStatus(cleaned);
    await sendToTab(tabId, {
      type: 'SHOW_BOOK_RESULT',
      result,
      selectionInfo: anchor,
    });
  } catch (error) {
    console.error(error);
    await sendToTab(tabId, {
      type: 'SHOW_BOOK_ERROR',
      title: cleaned,
      error: error.message || 'Availability check failed',
      selectionInfo: anchor,
    });
  }
}

async function runCheckForActiveSelection(tabId) {
  const payload = await readSelectionFromTab(tabId);
  if (!payload?.text) {
    return;
  }

  await runCheckForTab(tabId, payload.text, {
    x: payload.x,
    y: payload.y,
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'GET_SETTINGS') {
    // Only extension-origin pages (e.g. options.html) may read the API key
    if (!isExtensionPageSender(sender)) {
      sendResponse({ ok: false, error: 'Unauthorized' });
      return false;
    }
    getSettings()
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === 'SAVE_SETTINGS') {
    if (!isExtensionPageSender(sender)) {
      sendResponse({ ok: false, error: 'Unauthorized' });
      return false;
    }
    saveSettings(message.settings)
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message.type === 'CHECK_BOOK') {
    const cleaned = cleanTitle(message.title);
    if (!cleaned) {
      sendResponse({ ok: false, error: 'Empty title' });
      return false;
    }

    fetchBookStatus(cleaned)
      .then((result) => {
        sendResponse({ ok: true, result });
      })
      .catch((error) => {
        console.error(error);
        sendResponse({
          ok: false,
          error: error.message || 'Availability check failed',
        });
      });

    return true;
  }

  return false;
});

if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener(async (command) => {
    if (command !== 'check-book') {
      return;
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      return;
    }

    await runCheckForActiveSelection(tab.id);
  });
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) {
    return;
  }

  await sendToTab(tab.id, { type: 'TOGGLE_DRAWER' });
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'check-book-context',
      title: 'Check this title',
      contexts: ['selection'],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== 'check-book-context' || !tab?.id) {
    return;
  }

  const selection = await readSelectionFromTab(tab.id);
  const title = info.selectionText || selection?.text || '';
  const anchor = selection
    ? { x: selection.x, y: selection.y }
    : { x: 24, y: 24 };

  await runCheckForTab(tab.id, title, anchor);
});
