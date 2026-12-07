const modeSelect = document.getElementById('mode-select');
const backendFields = document.getElementById('backend-fields');
const browserFields = document.getElementById('browser-fields');
const backendUrlInput = document.getElementById('backend-url');
const apiKeyInput = document.getElementById('api-key');
const librariesInput = document.getElementById('libraries-input');
const libbyInput = document.getElementById('libby-input');
const saveBtn = document.getElementById('save-btn');
const saveStatus = document.getElementById('save-status');

function updateModeVisibility(mode) {
  const isBackend = mode === 'backend';
  backendFields.classList.toggle('hidden', !isBackend);
  browserFields.classList.toggle('hidden', isBackend);
}

function formatLibraries(libraries) {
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

function parseLibraries(text) {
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

function parseLibby(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

modeSelect.addEventListener('change', () => {
  updateModeVisibility(modeSelect.value);
});

chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (response) => {
  if (chrome.runtime.lastError || !response?.ok) {
    saveStatus.textContent = 'Could not load settings.';
    saveStatus.className = 'opt-status err';
    return;
  }

  const s = response.settings || {};
  const mode = s.mode === 'backend' ? 'backend' : 'browser';
  modeSelect.value = mode;
  backendUrlInput.value = s.backendUrl || 'http://127.0.0.1:8000';
  apiKeyInput.value = s.openrouterApiKey || '';
  librariesInput.value = formatLibraries(s.libraries);
  libbyInput.value = (s.libbyUrls || []).join('\n');
  updateModeVisibility(mode);
});

saveBtn.addEventListener('click', () => {
  saveBtn.disabled = true;
  saveStatus.textContent = 'Saving…';
  saveStatus.className = 'opt-status';

  const payload = {
    mode: modeSelect.value,
    backendUrl: backendUrlInput.value.trim() || 'http://127.0.0.1:8000',
    openrouterApiKey: apiKeyInput.value.trim(),
    libraries: parseLibraries(librariesInput.value),
    libbyUrls: parseLibby(libbyInput.value),
  };

  chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: payload }, (response) => {
    saveBtn.disabled = false;
    if (chrome.runtime.lastError || !response?.ok) {
      saveStatus.textContent = `Error: ${chrome.runtime.lastError?.message || response?.error || 'Could not save'}`;
      saveStatus.className = 'opt-status err';
      return;
    }

    saveStatus.textContent = 'Saved! API key is stored locally; library URLs are synced.';
    saveStatus.className = 'opt-status ok';
    setTimeout(() => {
      saveStatus.textContent = '';
    }, 3500);
  });
});
