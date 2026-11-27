// Login Google (Google Identity Services, token flow) + pemanggil REST Sheets/Drive + Google Picker.
import { CONFIG, SCOPES } from './config.js';

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

let tokenClient = null;
let accessToken = null;
let expiresAt = 0;

export class AuthError extends Error {
  constructor(msg = 'Sesi Google berakhir') { super(msg); this.name = 'AuthError'; }
}

export function isConfigured() {
  return !/ISI_/.test(CONFIG.CLIENT_ID) && !/ISI_/.test(CONFIG.API_KEY) && !/ISI_/.test(CONFIG.APP_ID);
}

function waitFor(check, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function loop() {
      if (check()) return resolve();
      if (Date.now() - t0 > timeoutMs) return reject(new Error('Gagal memuat layanan Google. Cek koneksi internet.'));
      setTimeout(loop, 100);
    })();
  });
}

export async function initAuth() {
  if (tokenClient) return;
  await waitFor(() => window.google && window.google.accounts && window.google.accounts.oauth2);
  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: CONFIG.CLIENT_ID,
    scope: SCOPES,
    callback: () => {}
  });
}

// Harus dipanggil dari aksi pengguna (klik/tap), supaya popup Google tidak diblokir.
export function requestToken({ prompt = '', hint = '' } = {}) {
  return new Promise((resolve, reject) => {
    if (!tokenClient) return reject(new Error('Layanan Google belum siap.'));
    tokenClient.callback = resp => {
      if (resp.error) return reject(new Error(resp.error_description || resp.error));
      if (!window.google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE)) {
        return reject(new Error('Izin Google Drive tidak dicentang. Ulangi dan centang izin "file yang dibuat aplikasi ini".'));
      }
      accessToken = resp.access_token;
      expiresAt = Date.now() + (Number(resp.expires_in || 3600) - 120) * 1000;
      saveToken();
      resolve(accessToken);
    };
    tokenClient.error_callback = err => {
      reject(new Error(err && err.type === 'popup_closed' ? 'Jendela login ditutup.' :
        'Popup login diblokir. Izinkan popup untuk situs ini lalu coba lagi.'));
    };
    const opts = { prompt };
    if (hint) opts.login_hint = hint;
    tokenClient.requestAccessToken(opts);
  });
}

// Token disimpan di sessionStorage (hilang saat aplikasi ditutup) agar reload halaman tidak memunculkan popup lagi.
function saveToken() {
  try { sessionStorage.setItem('ff_tok', JSON.stringify({ t: accessToken, e: expiresAt })); } catch { /* abaikan */ }
}
export function restoreToken() {
  try {
    const v = JSON.parse(sessionStorage.getItem('ff_tok') || 'null');
    if (v && v.t && v.e > Date.now()) { accessToken = v.t; expiresAt = v.e; }
  } catch { /* abaikan */ }
}

export function hasToken() { return !!accessToken && Date.now() < expiresAt; }
export function getToken() { return accessToken; }

export function signOutGoogle() {
  if (accessToken && window.google?.accounts?.oauth2) {
    try { window.google.accounts.oauth2.revoke(accessToken, () => {}); } catch { /* abaikan */ }
  }
  accessToken = null; expiresAt = 0;
  try { sessionStorage.removeItem('ff_tok'); } catch { /* abaikan */ }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function api(url, { method = 'GET', body, query } = {}) {
  if (!hasToken()) throw new AuthError();
  if (query) {
    const qs = new URLSearchParams();
    Object.entries(query).forEach(([k, v]) => {
      if (Array.isArray(v)) v.forEach(x => qs.append(k, x)); else if (v !== undefined) qs.append(k, v);
    });
    url += (url.includes('?') ? '&' : '?') + qs.toString();
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: 'Bearer ' + accessToken,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
    } catch (e) {
      if (attempt < 3) { await sleep(800 * (attempt + 1)); continue; }
      throw new Error('Tidak ada koneksi internet.');
    }
    if (res.status === 401) { accessToken = null; expiresAt = 0; throw new AuthError(); }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await sleep(1000 * Math.pow(2, attempt));
      continue;
    }
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const msg = data?.error?.message || ('HTTP ' + res.status);
      const err = new Error(msg); err.status = res.status; throw err;
    }
    return data;
  }
}

// ---------- Sheets ----------
export const sheets = {
  create: body => api(SHEETS, { method: 'POST', body }),
  meta: id => api(`${SHEETS}/${id}`, { query: { fields: 'properties.title,sheets.properties(sheetId,title)' } }),
  batchGet: (id, ranges) => api(`${SHEETS}/${id}/values:batchGet`, {
    query: { ranges, valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' }
  }),
  get: (id, range) => api(`${SHEETS}/${id}/values/${encodeURIComponent(range)}`, {
    query: { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' }
  }),
  append: (id, range, values) => api(`${SHEETS}/${id}/values/${encodeURIComponent(range)}:append`, {
    method: 'POST', query: { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' }, body: { values }
  }),
  batchUpdateValues: (id, data) => api(`${SHEETS}/${id}/values:batchUpdate`, {
    method: 'POST', body: { valueInputOption: 'RAW', data }
  }),
  batchClear: (id, ranges) => api(`${SHEETS}/${id}/values:batchClear`, { method: 'POST', body: { ranges } }),
  batchUpdate: (id, requests) => api(`${SHEETS}/${id}:batchUpdate`, { method: 'POST', body: { requests } })
};

// ---------- Drive ----------
export const drive = {
  findAppFiles: () => api(DRIVE, {
    query: {
      q: "appProperties has { key='ffApp' and value='1' } and trashed=false and mimeType='application/vnd.google-apps.spreadsheet'",
      fields: 'files(id,name,modifiedTime,ownedByMe)',
      orderBy: 'modifiedTime desc',
      spaces: 'drive',
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true'
    }
  }),
  get: id => api(`${DRIVE}/${id}`, { query: { fields: 'id,name,ownedByMe,capabilities(canEdit,canShare)', supportsAllDrives: 'true' } }),
  tag: id => api(`${DRIVE}/${id}`, { method: 'PATCH', body: { appProperties: { ffApp: '1' } }, query: { supportsAllDrives: 'true' } }),
  copy: (id, name) => api(`${DRIVE}/${id}/copy`, { method: 'POST', body: { name }, query: { supportsAllDrives: 'true' } }),
  share: (id, email) => api(`${DRIVE}/${id}/permissions`, {
    method: 'POST',
    query: { sendNotificationEmail: 'true', emailMessage: 'Kamu diundang ke database Family Finance keluarga. Buka aplikasi Family Finance, login dengan akun Google ini, lalu pilih "Gabung ke database keluarga".', supportsAllDrives: 'true' },
    body: { type: 'user', role: 'writer', emailAddress: email }
  })
};

export const userInfo = () => api('https://www.googleapis.com/oauth2/v3/userinfo');

// ---------- Google Picker (untuk membuka spreadsheet yang dibagikan / database lama) ----------
let pickerReady = null;
function loadPicker() {
  if (pickerReady) return pickerReady;
  pickerReady = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://apis.google.com/js/api.js';
    s.onload = () => window.gapi.load('picker', { callback: resolve, onerror: () => reject(new Error('Gagal memuat Google Picker')) });
    s.onerror = () => reject(new Error('Gagal memuat Google Picker'));
    document.head.appendChild(s);
  });
  return pickerReady;
}

export async function pickSpreadsheet() {
  await loadPicker();
  const gp = window.google.picker;
  return new Promise(resolve => {
    const view = new gp.DocsView(gp.ViewId.SPREADSHEETS).setMode(gp.DocsViewMode.LIST).setIncludeFolders(false);
    const picker = new gp.PickerBuilder()
      .addView(view)
      .setOAuthToken(accessToken)
      .setDeveloperKey(CONFIG.API_KEY)
      .setAppId(CONFIG.APP_ID)
      .setTitle('Pilih spreadsheet database Family Finance')
      .setCallback(data => {
        if (data.action === gp.Action.PICKED) resolve(data.docs[0] ? { id: data.docs[0].id, name: data.docs[0].name } : null);
        else if (data.action === gp.Action.CANCEL) resolve(null);
      })
      .build();
    picker.setVisible(true);
  });
}
