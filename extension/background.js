const API_BASE = 'http://127.0.0.1:8000';

function cleanTitle(rawTitle) {
  if (!rawTitle) {
    return '';
  }

  return String(rawTitle)
    .replace(/\s+/g, ' ')
    .replace(/[\u2018\u2019\u201C\u201D"'\[\](){}<>]+/g, '')
    .trim();
}

async function fetchBookStatus(title) {
  const response = await fetch(`${API_BASE}/check`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ title }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Backend request failed (${response.status}): ${text}`);
  }

  return response.json();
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
      error: error.message || 'Could not reach local backend',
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
          error: error.message || 'Could not reach local backend',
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
