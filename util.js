// Helper umum: escape HTML, format rupiah, tanggal lokal, ID, hash PIN.

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function formatRp(num) {
  const val = Math.round(Number(num) || 0);
  return (val < 0 ? '-Rp ' : 'Rp ') + Math.abs(val).toLocaleString('id-ID');
}

export function parseRp(str) {
  return Number(String(str ?? '').replace(/\D/g, '')) || 0;
}

export function num(v) {
  if (typeof v === 'number') return v;
  const n = Number(String(v ?? '').replace(',', '.').trim());
  return isNaN(n) ? 0 : n;
}

export function str(v) { return String(v ?? '').trim(); }

export function truthy(v) {
  return v === true || String(v).trim().toUpperCase() === 'TRUE';
}

const pad = n => String(n).padStart(2, '0');

// Tanggal hari ini menurut jam perangkat (WIB di HP pengguna Indonesia), bukan UTC.
export function todayISO(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function currentPeriod(d = new Date()) { return todayISO(d).slice(0, 7); }

// Normalisasi nilai sel tanggal: string ISO, Date, atau serial number Sheets.
export function normDate(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') {
    // Serial Sheets: hari sejak 1899-12-30
    const ms = Math.round((v - 25569) * 86400000);
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  if (v instanceof Date) return todayISO(v);
  const s = String(v).trim();
  const m = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/);
  if (m) return m[3] ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : `${m[1]}-${pad(m[2])}`;
  const m2 = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); // dd/mm/yyyy
  if (m2) return `${m2[3]}-${pad(m2[2])}-${pad(m2[1])}`;
  return s.slice(0, 10);
}
export function normPeriod(v) { return normDate(v).slice(0, 7); }

export function addMonths(period, n) {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export function periodLabel(p) {
  const [y, m] = String(p).split('-').map(Number);
  if (!y || !m) return p;
  return new Date(y, m - 1, 1).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
}

export function dateLabel(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
function rand(n = 4) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, b => (b % 36).toString(36)).join('').toUpperCase();
}
export function newId(prefix) { return `${prefix}-${stamp()}-${rand()}`; }
export function randomSalt() { return rand(16); }

// PIN di-hash dengan PBKDF2 (100.000 iterasi) + salt keluarga.
// Catatan: PIN 4-6 digit tetap kunci kenyamanan, bukan pengaman utama.
// Pengaman utama adalah akses akun Google ke spreadsheet.
export async function hashPin(pin, salt) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode('ff:' + salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
  return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, '0')).join('');
}

export function isValidPin(pin) { return /^\d{4}$/.test(String(pin)); }

export function storeGet(key, fallback = null) {
  try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); }
  catch { return fallback; }
}
export function storeSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* storage penuh / diblokir */ }
}
export function storeDel(key) { try { localStorage.removeItem(key); } catch { /* abaikan */ } }
