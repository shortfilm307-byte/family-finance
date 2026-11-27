// Tampilan & alur aplikasi Family Finance (PWA, opsi C).
import { CONFIG } from './config.js';
import {
  isConfigured, initAuth, requestToken, hasToken, restoreToken, signOutGoogle,
  AuthError, drive, userInfo, pickSpreadsheet
} from './google.js';
import { db, loadDb, schemaVersion, SCHEMA_VERSION, createDatabase, migrateV1, DEFAULT_CATEGORIES } from './db.js';
import * as L from './logic.js';
import {
  esc, formatRp, parseRp, todayISO, currentPeriod, addMonths, periodLabel, dateLabel,
  hashPin, isValidPin, storeGet, storeSet, storeDel, str
} from './util.js';

const $ = id => document.getElementById(id);

const state = {
  user: null,
  saved: storeGet('ff_db'),        // { id, email }
  pin: '',
  page: 'home',
  txFilter: 'ALL',
  entryMode: 'Pengeluaran',
  editTxId: null,
  budgetPeriod: currentPeriod(),
  budgetTab: 'anggaran',
  billFilter: 'Unpaid',
  wiz: null,
  pendingMigrate: false,
  chart: null,
  formSubmit: null,
  confirmResolve: null,
  busy: false
};

// ================= LAYAR & UTILITAS UI =================
const SCREENS = ['scrBoot', 'scrNotConfigured', 'scrWelcome', 'scrChooser', 'scrWizard', 'scrMigrate', 'scrProgress'];
function showScreen(id) {
  SCREENS.forEach(s => { $(s).hidden = s !== id; });
  $('pinScreen').classList.add('hidden');
  $('appShell').hidden = true;
}
function showApp() { SCREENS.forEach(s => { $(s).hidden = true; }); $('pinScreen').classList.add('hidden'); $('appShell').hidden = false; }
function progress(text) { showScreen('scrProgress'); $('progressText').textContent = text; }
function showError(id, msg) { const el = $(id); el.textContent = msg; el.hidden = !msg; }
function setLoading(on) { $('loader').style.display = on ? 'block' : 'none'; }
let toastTimer = null;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.style.display = 'block';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.style.display = 'none'; }, 3000);
}
function errMsg(e) { return e instanceof AuthError ? 'Sesi Google berakhir. Tekan "Sambungkan".' : (e?.message || String(e)); }
const isAdmin = () => state.user && state.user.role === 'Admin';
const R = () => db.rows;

function confirmBox(title, text, yes = 'Ya') {
  $('confirmTitle').textContent = title; $('confirmText').textContent = text; $('confirmYesBtn').textContent = yes;
  $('confirmModal').classList.add('open');
  return new Promise(res => { state.confirmResolve = res; });
}

// Form modal serbaguna. fields: [{id,label,type,value,options,hint,rupiah}]
function openForm({ title, fields, submitText = 'Simpan', onSubmit, intro = '' }) {
  $('formTitle').textContent = title;
  $('formSubmit').textContent = submitText;
  $('formSubmit').hidden = false;
  $('formBody').innerHTML = (intro ? `<p style="font-size:12px;color:var(--text-muted);margin-bottom:12px;line-height:1.5;">${intro}</p>` : '') +
    fields.map(f => {
      let input;
      if (f.type === 'select') {
        input = `<select class="form-control" id="f_${f.id}">${f.options.map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(f.value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
      } else {
        const v = f.rupiah && f.value ? Number(f.value).toLocaleString('id-ID') : (f.value ?? '');
        input = `<input class="form-control" id="f_${f.id}" type="${f.type || 'text'}" value="${esc(v)}" ${f.rupiah ? 'inputmode="numeric" data-rupiah' : ''} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ''}>`;
      }
      return `<div class="form-group"><label>${esc(f.label)}</label>${input}${f.hint ? `<small style="font-size:10px;color:var(--text-muted);display:block;margin-top:4px;">${esc(f.hint)}</small>` : ''}</div>`;
    }).join('');
  showError('formError', '');
  state.formSubmit = async () => {
    const vals = {};
    fields.forEach(f => { const el = $('f_' + f.id); vals[f.id] = f.rupiah ? parseRp(el.value) : el.value.trim(); });
    return onSubmit(vals);
  };
  $('formModal').classList.add('open');
}
function closeForm() { $('formModal').classList.remove('open'); state.formSubmit = null; }

// Jalankan aksi tulis: loader, pesan, muat ulang data.
async function run(fn, { reload = true } = {}) {
  if (state.busy) return;
  state.busy = true; setLoading(true);
  try {
    const msg = await fn();
    if (reload) await refreshData();
    if (msg) toast(msg);
    return true;
  } catch (e) {
    if (e instanceof AuthError) $('reconnectBar').hidden = false;
    toast(errMsg(e));
    return false;
  } finally { state.busy = false; setLoading(false); }
}

// ================= TEMA =================
function autoTheme() { const h = new Date().getHours(); return (h >= 17 || h < 6) ? 'dark' : 'light'; }
function applyTheme(theme, manual) {
  document.body.classList.toggle('dark', theme === 'dark');
  $('themeIcon').textContent = theme === 'dark' ? '🌙' : '☀️';
  if (manual) { storeSet('ff_theme', theme); }
}
function initTheme() {
  applyTheme(storeGet('ff_theme') || autoTheme(), false);
  setInterval(() => { if (!storeGet('ff_theme')) applyTheme(autoTheme(), false); }, 60000);
}

// ================= BOOT & LOGIN =================
async function boot() {
  initTheme();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (!isConfigured()) return showScreen('scrNotConfigured');
  try { await initAuth(); } catch (e) { showScreen('scrWelcome'); return showError('welcomeError', errMsg(e)); }
  restoreToken();
  state.email = state.saved?.email || '';
  const cache = state.saved && storeGet('ff_cache_' + state.saved.id);
  if (state.saved && cache) showPin(cache.familyName);
  else showScreen('scrWelcome');
}

async function login() {
  showError('welcomeError', '');
  try {
    await requestToken({ prompt: 'select_account' });
    progress('Mencari database keluarga di Google Drive…');
    const info = await userInfo();
    state.email = info.email;
    const found = (await drive.findAppFiles()).files || [];
    const saved = state.saved;
    if (saved && saved.email === info.email && found.some(f => f.id === saved.id)) return openDb(saved.id);
    if (found.length === 1) return openDb(found[0].id);
    showChooser(found);
  } catch (e) {
    showScreen('scrWelcome'); showError('welcomeError', errMsg(e));
  }
}

function showChooser(found = []) {
  showScreen('scrChooser');
  $('chooserEmail').textContent = state.email || '';
  showError('chooserError', '');
  $('chooserFound').innerHTML = found.length ? `<p style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:8px;">Database yang ditemukan</p>` +
    found.map(f => `<button class="choice" data-action="openFound" data-id="${esc(f.id)}"><strong>${esc(f.name)}</strong><small>${f.ownedByMe ? 'Milik kamu' : 'Dibagikan ke kamu'} · diubah ${esc(dateLabel(String(f.modifiedTime).slice(0, 10)))}</small></button>`).join('') +
    `<p style="font-size:12px;font-weight:700;color:var(--text-muted);margin:14px 0 8px;">Atau</p>` : '';
}

async function openDb(id) {
  progress('Membuka database…');
  try {
    await loadDb(id);
    const v = schemaVersion();
    if (v === 1) {
      $('migName').textContent = db.title; $('migFamily').value = '';
      showError('migError', ''); return showScreen('scrMigrate');
    }
    if (v === 0) throw new Error('Spreadsheet ini bukan database Family Finance.');
    if (v > SCHEMA_VERSION) throw new Error('Database ini dibuat oleh versi aplikasi yang lebih baru. Muat ulang halaman (tarik ke bawah) lalu coba lagi.');
    await finishOpen();
  } catch (e) {
    showChooser(); showError('chooserError', errMsg(e));
  }
}

async function finishOpen() {
  state.saved = { id: db.id, email: state.email || state.saved?.email || '' };
  storeSet('ff_db', state.saved);
  cacheUsers();
  try { await drive.tag(db.id); } catch { /* anggota tanpa izin ubah metadata: abaikan */ }
  showPin(str(db.config.familyName));
}

// Simpan hash PIN + salt di perangkat agar layar PIN bisa dipakai sebelum data dimuat.
function cacheUsers() {
  storeSet('ff_cache_' + db.id, {
    familyName: str(db.config.familyName) || db.title,
    salt: str(db.config.pinSalt),
    users: L.activeUsers(db.rows).map(u => ({ userId: u.userId, nama: u.nama, role: u.role, pinHash: u.pinHash }))
  });
}

async function pickDb() {
  try {
    if (!hasToken()) await requestToken({ prompt: '', hint: state.email });
    const f = await pickSpreadsheet();
    if (f) openDb(f.id);
  } catch (e) { showError('chooserError', errMsg(e)); }
}

function signOut() {
  if (state.saved) storeDel('ff_cache_' + state.saved.id);
  storeDel('ff_db'); state.saved = null; state.user = null;
  signOutGoogle();
  $('menuModal').classList.remove('open');
  showScreen('scrWelcome');
}

async function switchDb() {
  $('menuModal').classList.remove('open');
  state.user = null;
  try {
    if (!hasToken()) await requestToken({ prompt: '', hint: state.saved?.email });
    progress('Mencari database…');
    const found = (await drive.findAppFiles()).files || [];
    showChooser(found);
  } catch (e) { showChooser(); showError('chooserError', errMsg(e)); }
}

// ================= PIN =================
function showPin(familyName) {
  SCREENS.forEach(s => { $(s).hidden = true; });
  $('appShell').hidden = true;
  state.pin = ''; updatePinDots();
  $('pinFamily').textContent = familyName || CONFIG.APP_NAME;
  $('pinHint').textContent = 'Masukkan PIN anggota keluarga';
  $('pinScreen').classList.remove('hidden');
}
function updatePinDots() {
  document.querySelectorAll('.pin-dot').forEach((d, i) => d.classList.toggle('filled', i < state.pin.length));
}
async function pressPin(k) {
  if (state.pin.length >= 4 || state.busy) return;
  state.pin += k; updatePinDots();
  if (state.pin.length < 4) return;
  state.busy = true;
  $('pinHint').textContent = 'Memeriksa PIN…';
  const pin = state.pin;
  try {
    // Minta token Google segera, selagi masih dalam aksi tap (agar popup tidak diblokir)
    const tokenP = hasToken() ? Promise.resolve() : requestToken({ prompt: '', hint: state.saved?.email }).catch(e => e);
    let user = await checkPinCached(pin);
    const tokRes = await tokenP;
    const tokenOk = !(tokRes instanceof Error) && hasToken();
    if (!user && tokenOk) { await loadDb(state.saved.id); cacheUsers(); user = await checkPinCached(pin); }
    if (!user) {
      state.pin = ''; updatePinDots();
      $('pinHint').textContent = 'PIN salah, coba lagi';
      return;
    }
    state.user = user;
    $('pinScreen').classList.add('hidden');
    showApp();
    switchPage('home');
    updateUserHeader();
    if (tokenOk) {
      $('reconnectBar').hidden = true;
      setLoading(true);
      await loadDb(state.saved.id); cacheUsers();
      renderAll();
    } else {
      $('reconnectBar').hidden = false;
      toast(tokRes instanceof Error ? tokRes.message : 'Sambungkan Google untuk memuat data.');
    }
  } catch (e) {
    toast(errMsg(e));
    if (e instanceof AuthError) $('reconnectBar').hidden = false;
  } finally { state.busy = false; setLoading(false); }
}
async function checkPinCached(pin) {
  const cache = storeGet('ff_cache_' + state.saved.id);
  if (!cache) return null;
  const h = await hashPin(pin, cache.salt);
  const u = cache.users.find(x => x.pinHash === h);
  return u ? { userId: u.userId, nama: u.nama, role: u.role } : null;
}
function lock() {
  $('menuModal').classList.remove('open');
  state.user = null;
  const cache = state.saved && storeGet('ff_cache_' + state.saved.id);
  showPin(cache?.familyName);
}
async function reconnect() {
  try {
    await requestToken({ prompt: '', hint: state.saved?.email });
    $('reconnectBar').hidden = true;
    await run(async () => '', { reload: true });
  } catch (e) { toast(errMsg(e)); }
}

function updateUserHeader() {
  if (!state.user) return;
  $('userNameLabel').textContent = 'Halo, ' + state.user.nama;
  $('userAvatar').textContent = state.user.nama.charAt(0).toUpperCase();
}

// ================= DATA & RENDER =================
async function refreshData() {
  await loadDb(state.saved.id);
  cacheUsers();
  renderAll();
}

function renderAll() {
  if (!db.id) return;
  renderHome();
  renderTx();
  if (state.page === 'budget') renderBudgetPage();
  if (state.page === 'forecast') renderForecast();
}

function txHTML(tx, full) {
  const sign = tx.jenis === 'Pengeluaran' ? '-' : (tx.jenis === 'Pemasukan' ? '+' : '⇄');
  const accInfo = tx.jenis === 'Transfer' ? `${tx.fromAccNama} → ${tx.toAccNama}` : (tx.jenis === 'Pengeluaran' ? tx.fromAccNama : tx.toAccNama);
  const title = tx.catatan || tx.categoryNama;
  const canEdit = state.user && ['Admin', 'Member'].includes(state.user.role) && !tx.billIdRef;
  const canDelete = full && isAdmin();
  const color = /^#[0-9a-fA-F]{3,8}$/.test(tx.categoryWarna) ? tx.categoryWarna : '#0284c7';
  return `
    <div class="tx-item">
      <div class="tx-left">
        <div class="tx-icon" style="background:${color}18; color:${color};">${esc(tx.categoryNama.charAt(0))}</div>
        <div class="tx-info">
          <div class="tx-title">${esc(title)}</div>
          <div class="tx-meta">${esc(dateLabel(tx.tanggal))} · ${esc(accInfo)} · oleh ${esc(tx.createdBy)}</div>
        </div>
      </div>
      <div class="tx-right">
        <div class="tx-amount ${esc(tx.jenis)}">${sign} ${formatRp(tx.nominal)}</div>
        <div class="tx-actions">
          ${canEdit ? `<button class="tx-edit" data-action="editTx" data-id="${esc(tx.txId)}">Edit</button>` : ''}
          ${canDelete ? `<button class="tx-del" data-action="deleteTx" data-id="${esc(tx.txId)}">Hapus</button>` : ''}
        </div>
      </div>
    </div>`;
}

function renderHome() {
  const d = L.dashboard(R(), currentPeriod());
  const s = d.summary;
  $('periodLabel').textContent = 'Periode ' + periodLabel(d.periode);
  $('safeToSpendVal').textContent = formatRp(s.safeToSpend);
  $('totalSaldoVal').textContent = formatRp(s.totalSaldo);
  $('reservedVal').textContent = formatRp(s.kewajibanBelumBayar + s.sisaAlokasiPrioritas + s.danaTarget);
  $('totalMasukVal').textContent = formatRp(s.totalMasuk);
  $('totalKeluarVal').textContent = formatRp(s.totalKeluar);
  const warn = Number(db.config.warnThreshold) || 500000;
  const badge = $('statusBadge');
  if (s.safeToSpend < 0) { badge.textContent = 'BAHAYA'; badge.style.background = '#e11d48'; }
  else if (s.safeToSpend < warn) { badge.textContent = 'WASPADA'; badge.style.background = '#d97706'; }
  else { badge.textContent = 'AMAN'; badge.style.background = 'rgba(255,255,255,0.18)'; }
  $('accountList').innerHTML = d.accounts.map(a => `
    <div class="acc-card"><span class="acc-type">${esc(a.tipe)}</span><div class="acc-name">${esc(a.nama)}</div><div class="acc-bal">${formatRp(a.saldo)}</div></div>`).join('')
    || '<p class="empty">Belum ada rekening.</p>';
  const recent = L.transactionList(R()).slice(0, 5);
  $('recentTxList').innerHTML = recent.length ? recent.map(tx => txHTML(tx, false)).join('')
    : '<p class="empty">Belum ada transaksi. Tekan tombol + di bawah untuk mulai mencatat.</p>';
}

function renderTx() {
  const q = $('txSearch').value.toLowerCase();
  const list = L.transactionList(R()).filter(tx =>
    (state.txFilter === 'ALL' || tx.jenis === state.txFilter) &&
    (!q || tx.categoryNama.toLowerCase().includes(q) || tx.catatan.toLowerCase().includes(q) || tx.createdBy.toLowerCase().includes(q)));
  const shown = list.slice(0, 300);
  $('allTxList').innerHTML = shown.length ? shown.map(tx => txHTML(tx, true)).join('') +
    (list.length > shown.length ? `<p class="empty">Menampilkan 300 dari ${list.length} transaksi. Gunakan pencarian untuk yang lebih lama.</p>` : '')
    : '<p class="empty">Tidak ada transaksi yang cocok.</p>';
}

// ---------- Entry / edit transaksi ----------
function accOptions(selected) {
  return L.accountsWithBalance(R()).map(a => `<option value="${esc(a.id)}" ${a.id === selected ? 'selected' : ''}>${esc(a.nama)} (${formatRp(a.saldo)})</option>`).join('');
}
function setEntryMode(mode, keepCat) {
  state.entryMode = mode;
  document.querySelectorAll('#entryModal .mode-tab').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  $('amountBox').className = 'amount-box ' + mode;
  $('amountLabel').textContent = 'Nominal ' + mode;
  $('groupCategory').hidden = mode === 'Transfer';
  $('groupFromAcc').hidden = mode === 'Pemasukan';
  $('groupToAcc').hidden = mode === 'Pengeluaran';
  $('labelFromAcc').textContent = mode === 'Transfer' ? 'Dari Rekening' : 'Rekening Sumber';
  $('labelToAcc').textContent = mode === 'Transfer' ? 'Ke Rekening' : 'Rekening Tujuan';
  const cats = L.categoryList(R()).filter(c => c.jenis === mode);
  const cur = keepCat || $('inputCategory').value;
  $('inputCategory').innerHTML = cats.map(c => `<option value="${esc(c.id)}" ${c.id === cur ? 'selected' : ''}>${esc(c.nama)} (${esc(c.prioritas)})</option>`).join('');
}
function openEntry(tx = null) {
  if (!db.id) return toast('Data belum dimuat.');
  state.editTxId = tx ? tx.txId : null;
  $('entryTitle').textContent = tx ? 'Edit Transaksi' : 'Catat Transaksi';
  $('btnSaveMore').hidden = !!tx;
  $('inputFromAcc').innerHTML = accOptions(tx?.fromAcc);
  $('inputToAcc').innerHTML = accOptions(tx?.toAcc);
  $('inputNominal').value = tx ? Number(tx.nominal).toLocaleString('id-ID') : '';
  $('inputTanggal').value = tx ? tx.tanggal : todayISO();
  $('inputCatatan').value = tx ? tx.catatan : '';
  setEntryMode(tx ? tx.jenis : 'Pengeluaran', tx?.categoryId);
  $('entryModal').classList.add('open');
  if (!tx) setTimeout(() => $('inputNominal').focus(), 150);
}
async function saveTx(keepOpen) {
  const p = {
    jenis: state.entryMode, nominal: parseRp($('inputNominal').value), tanggal: $('inputTanggal').value,
    categoryId: $('inputCategory').value, fromAcc: $('inputFromAcc').value, toAcc: $('inputToAcc').value, catatan: $('inputCatatan').value
  };
  const editId = state.editTxId;
  const ok = await run(() => editId ? L.editTransaction(editId, p, state.user) : L.saveTransaction(p, state.user));
  if (!ok) return;
  if (keepOpen && !editId) { $('inputNominal').value = ''; $('inputCatatan').value = ''; $('inputNominal').focus(); }
  else $('entryModal').classList.remove('open');
}

// ---------- Halaman ----------
function switchPage(page) {
  state.page = page;
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + page));
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.id === 'nav-' + page));
  window.scrollTo(0, 0);
  if (!db.id) return;
  if (page === 'budget') renderBudgetPage();
  if (page === 'forecast') renderForecast();
}

// ---------- Anggaran / Tagihan / Gaji ----------
function renderBudgetPage() {
  const periods = L.availablePeriods(R());
  if (!periods.includes(state.budgetPeriod)) periods.push(state.budgetPeriod);
  $('budgetPeriodSelect').innerHTML = periods.sort().reverse().map(p => `<option value="${esc(p)}" ${p === state.budgetPeriod ? 'selected' : ''}>${esc(periodLabel(p))}</option>`).join('');
  document.querySelectorAll('#budgetSegTabs .seg-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === state.budgetTab));
  ['anggaran', 'tagihan', 'gaji'].forEach(t => { $('tab-' + t).hidden = t !== state.budgetTab; });
  const d = L.budgetSummary(R(), state.budgetPeriod);
  renderBudgetTab(d); renderBillTab(d); renderIncomeTab(d);
}

function renderBudgetTab(d) {
  $('budTotal').textContent = formatRp(d.summary.totalBudget);
  $('budRealisasi').textContent = formatRp(d.summary.totalRealisasi);
  $('budSisa').textContent = formatRp(d.summary.sisaBudget);
  $('btnCopyBudget').hidden = !isAdmin();
  const cats = L.categoryList(R()).filter(c => c.jenis === 'Pengeluaran');
  $('budgetList').innerHTML = cats.map(c => {
    const b = d.budgets.find(x => x.categoryId === c.id);
    const budget = b ? b.nominal : 0;
    const real = d.realisasiByCat[c.id] || 0;
    const pct = budget > 0 ? Math.min(100, Math.round(real / budget * 100)) : (real > 0 ? 100 : 0);
    const color = pct >= 100 ? '#e11d48' : (pct >= 75 ? '#d97706' : '#059669');
    return `
      <div class="budget-row" data-action="budgetDetail" data-id="${esc(c.id)}">
        <div class="budget-row-head"><strong>${esc(c.nama)}</strong>${isAdmin() ? `<button data-action="editBudget" data-id="${esc(c.id)}">Atur</button>` : ''}</div>
        <div class="progress-bar"><div class="progress-fill" style="width:${pct}%; background:${color};"></div></div>
        <div class="budget-meta"><span>${formatRp(real)} / ${formatRp(budget)}</span><span>${budget > 0 ? pct + '%' : '-'}</span></div>
      </div>`;
  }).join('');
}

function editBudget(catId) {
  const cat = L.categoryList(R()).find(c => c.id === catId);
  const b = L.budgetList(R(), state.budgetPeriod).find(x => x.categoryId === catId);
  openForm({
    title: 'Atur Budget: ' + (cat ? cat.nama : ''),
    intro: 'Periode ' + esc(periodLabel(state.budgetPeriod)),
    fields: [{ id: 'nominal', label: 'Nominal Budget (Rp)', rupiah: true, value: b ? b.nominal : '' }],
    onSubmit: v => L.saveBudget(state.budgetPeriod, catId, v.nominal, state.user)
  });
}

function budgetDetail(catId) {
  const cat = L.categoryList(R()).find(c => c.id === catId);
  const d = L.budgetSummary(R(), state.budgetPeriod);
  const b = d.budgets.find(x => x.categoryId === catId);
  const budget = b ? b.nominal : 0, real = d.realisasiByCat[catId] || 0;
  const txs = L.transactionList(R()).filter(t => t.jenis === 'Pengeluaran' && t.categoryId === catId && t.periode === state.budgetPeriod);
  $('formTitle').textContent = cat ? cat.nama : 'Detail';
  $('formSubmit').textContent = 'Atur Budget';
  $('formSubmit').hidden = !isAdmin();
  $('formBody').innerHTML = `
    <div class="budget-detail-grid">
      <div class="budget-detail-box"><small>Budget</small><strong>${formatRp(budget)}</strong></div>
      <div class="budget-detail-box out"><small>Terpakai</small><strong>${formatRp(real)}</strong></div>
    </div>
    <p style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">Sisa: <strong>${formatRp(budget - real)}</strong> · ${txs.length} transaksi</p>
    <div style="max-height:240px;overflow-y:auto;">${txs.map(t => `<div style="display:flex;justify-content:space-between;font-size:12px;padding:6px 0;border-bottom:1px solid var(--border);"><span>${esc(dateLabel(t.tanggal))} · ${esc(t.catatan || t.categoryNama)}</span><strong>${formatRp(t.nominal)}</strong></div>`).join('')}</div>`;
  showError('formError', '');
  state.formSubmit = async () => { closeForm(); editBudget(catId); return null; };
  $('formModal').classList.add('open');
}

function renderBillTab(d) {
  const all = d.bills;
  const unpaid = all.filter(b => b.status !== 'Paid'), paid = all.filter(b => b.status === 'Paid');
  document.querySelectorAll('#billSegTabs .seg-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.f === state.billFilter);
    b.textContent = (b.dataset.f === 'Unpaid' ? 'Belum Dibayar' : 'Sudah Dibayar') + ` (${b.dataset.f === 'Unpaid' ? unpaid.length : paid.length})`;
  });
  $('btnAddBill').hidden = !isAdmin();
  const list = state.billFilter === 'Paid' ? paid : unpaid;
  const today = todayISO();
  const summary = `
    <div class="mini-summary" style="margin-bottom:12px;">
      <div><small>Sisa Belum Dibayar</small><strong style="color:var(--danger);">${formatRp(unpaid.reduce((s, b) => s + b.sisa, 0))}</strong></div>
      <div><small>Sudah Dibayar</small><strong style="color:var(--emerald-700);">${formatRp(all.reduce((s, b) => s + b.terbayar, 0))}</strong></div>
      <div><small>Jumlah Tagihan</small><strong>${all.length}</strong></div>
    </div>`;
  if (!list.length) { $('billList').innerHTML = summary + '<p class="empty">Tidak ada tagihan di periode ini.</p>'; return; }
  const cats = {}; L.categoryList(R(), { includeInactive: true }).forEach(c => { cats[c.id] = c; });
  $('billList').innerHTML = summary + list.map(b => {
    const isPaid = b.status === 'Paid';
    const overdue = !isPaid && b.jatuhTempo && b.jatuhTempo < today;
    const parsial = !isPaid && b.terbayar > 0;
    const id = esc(b.billId);
    let actions = '';
    if (isPaid) {
      actions = isAdmin() ? `<button class="btn-pay danger" data-action="unpayBill" data-id="${id}">Batalkan</button>` : '<span style="font-size:11px;color:var(--emerald-700);font-weight:700;">Lunas</span>';
    } else {
      actions = `<div style="display:flex; flex-direction:column; gap:6px;">
        <button class="btn-pay" data-action="payBill" data-id="${id}">${parsial ? 'Lunasi Sisa' : 'Bayar'}</button>
        ${isAdmin() ? `<div style="display:flex; gap:6px;">
          <button class="tx-edit" style="flex:1;background:var(--info-bg);padding:4px;border-radius:6px;font-size:10px;" data-action="editBill" data-id="${id}">Edit</button>
          ${parsial ? `<button class="tx-del" style="flex:1;background:var(--danger-bg);color:var(--danger);padding:4px;border-radius:6px;font-size:10px;" data-action="unpayBill" data-id="${id}">Batal</button>`
          : `<button class="tx-del" style="flex:1;background:var(--danger-bg);color:var(--danger);padding:4px;border-radius:6px;font-size:10px;" data-action="deleteBill" data-id="${id}">Hapus</button>`}
        </div>` : ''}
      </div>`;
    }
    const nominal = parsial
      ? `<div style="font-size:13px;font-weight:800;margin-top:4px;color:var(--info);">Sisa: ${formatRp(b.sisa)}</div><div style="font-size:10px;color:var(--text-muted);">dari total ${formatRp(b.nominal)}</div>`
      : `<div style="font-size:13px;font-weight:800;margin-top:4px;">${formatRp(b.nominal)}</div>`;
    return `
      <div class="bill-card" ${overdue ? 'style="border-color:var(--danger);"' : ''}>
        <div class="bill-info">
          <strong>${esc(b.nama)} ${overdue ? '<span style="color:var(--danger);font-size:10px;">⚠ Lewat jatuh tempo</span>' : ''}</strong>
          <small>${esc(cats[b.categoryId]?.nama || '-')} · JT ${esc(dateLabel(b.jatuhTempo))} · ${esc(b.tipe)}</small>
          ${nominal}
        </div>
        ${actions}
      </div>`;
  }).join('');
}

function openBillModal() {
  const cats = L.categoryList(R()).filter(c => c.jenis === 'Pengeluaran');
  openForm({
    title: 'Tambah Tagihan',
    intro: 'Tagihan dibuat mulai periode ' + esc(periodLabel(state.budgetPeriod)) + '.',
    fields: [
      { id: 'nama', label: 'Nama tagihan', placeholder: 'Contoh: Cicilan Motor' },
      { id: 'categoryId', label: 'Kategori', type: 'select', options: cats.map(c => ({ value: c.id, label: c.nama })) },
      { id: 'nominal', label: 'Nominal per bulan (Rp)', rupiah: true },
      { id: 'tipe', label: 'Tipe', type: 'select', value: 'Rutin', options: [{ value: 'Rutin', label: 'Rutin (berulang)' }, { value: 'Cicilan', label: 'Cicilan (diberi nomor ke-n)' }] },
      { id: 'totalBulan', label: 'Berapa bulan', type: 'number', value: 12, hint: 'Contoh: 12 untuk setahun, 24 untuk cicilan 2 tahun. Maksimal 120.' },
      { id: 'hari', label: 'Tanggal jatuh tempo (1-28)', type: 'number', value: 1 }
    ],
    onSubmit: v => L.generateBills({ ...v, jatuhTempoHari: v.hari, periodeMulai: state.budgetPeriod }, state.user)
  });
}

function payBill(billId) {
  const b = L.billList(R()).find(x => x.billId === billId);
  if (!b) return;
  openForm({
    title: 'Bayar Tagihan',
    intro: `Bayar <strong>${esc(b.nama)}</strong><br>Sisa tagihan: <strong>${formatRp(b.sisa)}</strong>`,
    submitText: 'Bayar Sekarang',
    fields: [
      { id: 'nominal', label: 'Nominal dibayar (Rp)', rupiah: true, value: b.sisa, hint: 'Ubah jika bayar sebagian.' },
      { id: 'fromAcc', label: 'Dari rekening', type: 'select', options: L.accountsWithBalance(R()).map(a => ({ value: a.id, label: `${a.nama} (${formatRp(a.saldo)})` })) },
      { id: 'tanggal', label: 'Tanggal bayar', type: 'date', value: todayISO() }
    ],
    onSubmit: v => L.payBill(billId, v, state.user)
  });
}

function editBill(billId) {
  const b = L.billList(R()).find(x => x.billId === billId);
  if (!b) return;
  openForm({
    title: 'Edit Tagihan',
    fields: [{ id: 'nama', label: 'Nama tagihan', value: b.nama }, { id: 'nominal', label: 'Nominal (Rp)', rupiah: true, value: b.nominal }],
    onSubmit: v => L.updateBill(billId, v, state.user)
  });
}

function renderIncomeTab(d) {
  $('btnAddIncome').hidden = !isAdmin();
  $('incomeList').innerHTML = d.incomeConfig.length ? d.incomeConfig.map(c => `
    <div class="income-card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong>${esc(c.sumber)} <span style="font-size:10px;background:var(--emerald-50);color:var(--emerald-700);padding:2px 6px;border-radius:6px;">${esc(c.jenis)}</span></strong>
        ${isAdmin() ? `<button class="tx-del" data-action="deactivateIncome" data-id="${esc(c.configId)}">Nonaktifkan</button>` : ''}
      </div>
      <small>Berlaku mulai ${esc(periodLabel(c.berlakuMulai))}</small>
      <div style="font-size:15px;font-weight:800;color:var(--emerald-600);margin-top:4px;">${formatRp(c.nominal)}</div>
    </div>`).join('') : '<p class="empty">Belum ada sumber pemasukan.</p>';
}

function openIncomeModal() {
  openForm({
    title: 'Tambah Pemasukan',
    intro: 'Kalau nama sumber sama dengan yang sudah ada, nominal lama diganti.',
    fields: [
      { id: 'sumber', label: 'Sumber pemasukan', placeholder: 'Contoh: Gaji Papa' },
      { id: 'jenis', label: 'Jenis', type: 'select', value: 'Tetap', options: [{ value: 'Tetap', label: 'Tetap' }, { value: 'Variabel', label: 'Variabel' }] },
      { id: 'nominal', label: 'Nominal per bulan (Rp)', rupiah: true }
    ],
    onSubmit: v => L.saveIncome({ ...v, berlakuMulai: state.budgetPeriod }, state.user)
  });
}

// ---------- Proyeksi & Target ----------
function renderForecast() {
  const d = L.forecast(R(), currentPeriod());
  $('fcIncome').textContent = formatRp(d.estIncome);
  $('fcOutcome').textContent = formatRp(d.estOutcome);
  $('btnAddTarget').hidden = !isAdmin();

  const labels = d.history.map(h => h.periode);
  const hist = [];
  let bal = d.currentSaldo;
  for (let i = d.history.length - 1; i >= 0; i--) { hist.unshift(bal); bal -= (d.history[i].masuk - d.history[i].keluar); }
  const fLabels = [], opt = [], real = [], pes = [];
  let so = d.currentSaldo, sr = d.currentSaldo, sp = d.currentSaldo;
  for (let i = 1; i <= 3; i++) {
    fLabels.push(addMonths(d.periode, i));
    so += d.estIncome * 1.1 - d.estOutcome * 0.9; opt.push(so);
    sr += d.estIncome - d.estOutcome; real.push(sr);
    sp += d.estIncome * 0.9 - d.estOutcome * 1.1; pes.push(sp);
  }
  const pad = Array(labels.length - 1).fill(null), last = hist[hist.length - 1];
  const short = p => { const [y, m] = p.split('-'); return ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'][Number(m) - 1] + ' ' + y.slice(2); };
  if (window.Chart) {
    if (state.chart) state.chart.destroy();
    const dark = document.body.classList.contains('dark');
    state.chart = new window.Chart($('forecastChart').getContext('2d'), {
      type: 'line',
      data: {
        labels: [...labels, ...fLabels].map(short),
        datasets: [
          { label: 'Realisasi', data: [...hist, null, null, null], borderColor: '#059669', borderWidth: 3, tension: 0.3 },
          { label: 'Optimis', data: [...pad, last, ...opt], borderColor: '#3b82f6', borderDash: [5, 5], borderWidth: 2 },
          { label: 'Realistis', data: [...pad, last, ...real], borderColor: '#f59e0b', borderDash: [5, 5], borderWidth: 2 },
          { label: 'Pesimis', data: [...pad, last, ...pes], borderColor: '#e11d48', borderDash: [5, 5], borderWidth: 2 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => c.dataset.label + ': ' + formatRp(c.parsed.y) } } },
        scales: {
          x: { ticks: { color: dark ? '#94a3b8' : '#64748b' }, grid: { display: false } },
          y: { ticks: { color: dark ? '#94a3b8' : '#64748b', callback: v => (v / 1e6).toFixed(1) + 'jt' }, grid: { color: dark ? '#1e293b' : '#e2e8f0' } }
        }
      }
    });
  }
  renderTargets();
}

function simulate() {
  const nominal = parseRp($('simNominal').value);
  if (!nominal) return;
  const d = L.forecast(R(), currentPeriod());
  let s = d.currentSaldo - nominal;
  let html = `Sisa saldo setelah beli: <strong>${formatRp(s)}</strong><br><br>`;
  for (let i = 1; i <= 3; i++) {
    s += d.estIncome - d.estOutcome;
    html += `${esc(periodLabel(addMonths(d.periode, i)))}: <strong style="color:${s < 0 ? '#e11d48' : 'inherit'}">${formatRp(s)}</strong><br>`;
  }
  $('simResult').innerHTML = html; $('simResult').hidden = false;
}

function renderTargets() {
  const list = L.targetList(R());
  $('targetList').innerHTML = list.length ? list.map(t => {
    const pct = t.targetNominal > 0 ? Math.min(100, Math.round(t.terkumpul / t.targetNominal * 100)) : 0;
    const id = esc(t.targetId);
    return `
      <div class="budget-row" style="cursor:default;">
        <div class="budget-row-head">
          <strong>${esc(t.nama)}</strong>
          <div class="target-actions">
            <button data-action="targetAdd" data-id="${id}">+ Dana</button>
            <button data-action="targetSub" data-id="${id}">− Pakai</button>
            ${isAdmin() ? `<button data-action="editTarget" data-id="${id}">Edit</button>` : ''}
          </div>
        </div>
        <div class="progress-bar" style="margin:8px 0;"><div class="progress-fill" style="width:${pct}%; background:var(--emerald-500);"></div></div>
        <div class="budget-meta"><span>${formatRp(t.terkumpul)} / ${formatRp(t.targetNominal)}</span><span style="font-weight:700;color:var(--emerald-700);">${pct}%</span></div>
        <div class="budget-meta" style="margin-top:4px;"><span>Di rekening: ${esc(t.accountNama)}</span><span>${t.targetTgl ? 'Target ' + esc(dateLabel(t.targetTgl)) : ''}</span></div>
      </div>`;
  }).join('') : '<p class="empty">Belum ada target tabungan.</p>';
}

function targetForm(targetId) {
  const t = targetId ? L.targetList(R()).find(x => x.targetId === targetId) : null;
  openForm({
    title: t ? 'Edit Target' : 'Target Tabungan',
    fields: [
      { id: 'nama', label: 'Nama target', value: t?.nama, placeholder: 'Contoh: Dana Darurat' },
      { id: 'accountId', label: 'Uangnya disimpan di rekening', type: 'select', value: t?.accountId, options: L.accountsWithBalance(R()).map(a => ({ value: a.id, label: a.nama })) },
      { id: 'targetNominal', label: 'Target nominal (Rp)', rupiah: true, value: t?.targetNominal },
      { id: 'alokasiBulanan', label: 'Alokasi per bulan (Rp, opsional)', rupiah: true, value: t?.alokasiBulanan },
      { id: 'targetTgl', label: 'Target tanggal (opsional)', type: 'date', value: t?.targetTgl }
    ],
    onSubmit: v => L.saveTarget({ ...v, targetId }, state.user)
  });
  if (t && isAdmin()) {
    const btn = document.createElement('button');
    btn.className = 'link-btn'; btn.style.color = 'var(--danger)'; btn.textContent = 'Tandai selesai / arsipkan target';
    btn.dataset.action = 'archiveTarget'; btn.dataset.id = targetId;
    $('formBody').appendChild(btn);
  }
}

function targetAdjust(targetId, sign) {
  const t = L.targetList(R()).find(x => x.targetId === targetId);
  if (!t) return;
  openForm({
    title: sign > 0 ? 'Tambah Dana Target' : 'Pakai Dana Target',
    intro: sign > 0
      ? `Menandai uang di <strong>${esc(t.accountNama)}</strong> untuk <strong>${esc(t.nama)}</strong>. Uang tidak dipindah; bagian ini tidak dihitung "aman dipakai".`
      : `Mengurangi dana yang ditandai untuk <strong>${esc(t.nama)}</strong> (terkumpul ${formatRp(t.terkumpul)}). Catat pengeluarannya seperti biasa di tombol +.`,
    fields: [{ id: 'nominal', label: 'Nominal (Rp)', rupiah: true }],
    onSubmit: v => L.adjustTarget(targetId, sign * v.nominal, state.user)
  });
}

// ---------- Menu ----------
function openMenu() {
  $('menuMeta').innerHTML = `Keluarga: <strong>${esc(str(db.config.familyName) || db.title)}</strong><br>Anggota aktif: <strong>${esc(state.user?.nama || '-')}</strong> (${esc(state.user?.role || '-')})<br>Akun Google: ${esc(state.saved?.email || '-')}`;
  $('menuSheetLink').href = db.id ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(db.id)}/edit` : '#';
  $('menuModal').classList.add('open');
}

// ================= WIZARD =================
const DEFAULT_ACCOUNTS = [
  { nama: 'Bank Utama', tipe: 'Bank', saldoAwal: 0 },
  { nama: 'Tabungan Keluarga', tipe: 'Bank', saldoAwal: 0 },
  { nama: 'Dompet Tunai', tipe: 'Kas', saldoAwal: 0 },
  { nama: 'E-Wallet', tipe: 'E-Wallet', saldoAwal: 0 }
];
const WIZ_STEPS = 6;

function startWizard() {
  state.wiz = { step: 0, members: [], accounts: DEFAULT_ACCOUNTS.map(a => ({ ...a })) };
  ['wFamily', 'wAdminName', 'wAdminPin', 'wAdminPin2', 'wIncSrc', 'wIncNom'].forEach(id => { $(id).value = ''; });
  $('wCats').innerHTML = DEFAULT_CATEGORIES.map((c, i) => `<label><input type="checkbox" data-cat="${i}" checked> ${esc(c[1])} <span class="tag">${esc(c[2])} · ${esc(c[3])}</span></label>`).join('');
  renderWizLists();
  showScreen('scrWizard');
  wizGo(0);
}
function renderWizLists() {
  const w = state.wiz;
  $('wMembers').innerHTML = w.members.map((m, i) => `
    <div class="wiz-row" data-member="${i}">
      <button class="wiz-del" data-action="wizDelMember" data-i="${i}">×</button>
      <input class="form-control" data-f="nama" placeholder="Nama, contoh: Mama" value="${esc(m.nama)}">
      <input class="form-control" data-f="email" type="email" placeholder="Email Google (opsional)" value="${esc(m.email)}">
      <div class="two">
        <select class="form-control" data-f="role"><option value="Member" ${m.role === 'Member' ? 'selected' : ''}>Member</option><option value="Admin" ${m.role === 'Admin' ? 'selected' : ''}>Admin</option></select>
        <input class="form-control" data-f="pin" inputmode="numeric" maxlength="4" type="password" placeholder="PIN 4 digit" value="${esc(m.pin)}">
      </div>
    </div>`).join('') || '<p class="empty" style="padding:8px;">Belum ada anggota lain.</p>';
  $('wAccounts').innerHTML = w.accounts.map((a, i) => `
    <div class="wiz-row" data-account="${i}">
      <button class="wiz-del" data-action="wizDelAccount" data-i="${i}">×</button>
      <input class="form-control" data-f="nama" placeholder="Nama rekening" value="${esc(a.nama)}">
      <div class="two">
        <select class="form-control" data-f="tipe">${['Bank', 'Kas', 'E-Wallet'].map(t => `<option ${a.tipe === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
        <input class="form-control" data-f="saldoAwal" inputmode="numeric" data-rupiah placeholder="Saldo awal" value="${a.saldoAwal ? Number(a.saldoAwal).toLocaleString('id-ID') : ''}">
      </div>
    </div>`).join('');
}
function readWizLists() {
  const w = state.wiz;
  document.querySelectorAll('#wMembers [data-member]').forEach(el => {
    const m = w.members[Number(el.dataset.member)];
    el.querySelectorAll('[data-f]').forEach(inp => { m[inp.dataset.f] = inp.value.trim(); });
  });
  document.querySelectorAll('#wAccounts [data-account]').forEach(el => {
    const a = w.accounts[Number(el.dataset.account)];
    el.querySelectorAll('[data-f]').forEach(inp => { a[inp.dataset.f] = inp.dataset.f === 'saldoAwal' ? parseRp(inp.value) : inp.value.trim(); });
  });
}
function wizGo(step) {
  state.wiz.step = step;
  document.querySelectorAll('.wiz-step').forEach(s => { s.hidden = Number(s.dataset.step) !== step; });
  $('wizDots').innerHTML = Array.from({ length: WIZ_STEPS }, (_, i) => `<span class="${i <= step ? 'on' : ''}"></span>`).join('');
  $('wizBackBtn').textContent = step === 0 ? 'Batal' : 'Kembali';
  $('wizNextBtn').textContent = step === WIZ_STEPS - 1 ? 'Buat Database' : 'Lanjut';
  showError('wizError', '');
  window.scrollTo(0, 0);
}
function wizValidate(step) {
  const w = state.wiz;
  if (step === 0 && !$('wFamily').value.trim()) return 'Isi nama keluarga.';
  if (step === 1) {
    if (!$('wAdminName').value.trim()) return 'Isi nama kamu.';
    if (!isValidPin($('wAdminPin').value)) return 'PIN harus 4 digit angka.';
    if ($('wAdminPin').value !== $('wAdminPin2').value) return 'Kedua PIN tidak sama.';
  }
  if (step === 2) {
    const pins = new Set([$('wAdminPin').value]);
    for (const m of w.members) {
      if (!m.nama) return 'Isi nama setiap anggota (atau hapus barisnya).';
      if (!isValidPin(m.pin)) return `PIN ${m.nama} harus 4 digit angka.`;
      if (pins.has(m.pin)) return `PIN ${m.nama} sudah dipakai anggota lain. Setiap anggota butuh PIN berbeda.`;
      if (m.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m.email)) return `Email ${m.nama} tidak valid.`;
      pins.add(m.pin);
    }
  }
  if (step === 3) {
    if (!w.accounts.length) return 'Minimal satu rekening.';
    if (w.accounts.some(a => !a.nama)) return 'Isi nama setiap rekening.';
  }
  if (step === 4 && !document.querySelectorAll('#wCats input:checked').length) return 'Pilih minimal satu kategori.';
  return '';
}
async function wizNext() {
  readWizLists();
  const err = wizValidate(state.wiz.step);
  if (err) return showError('wizError', err);
  if (state.wiz.step < WIZ_STEPS - 1) return wizGo(state.wiz.step + 1);
  const w = state.wiz;
  const data = {
    familyName: $('wFamily').value.trim(),
    users: [{ nama: $('wAdminName').value.trim(), email: state.email || '', pin: $('wAdminPin').value, role: 'Admin' },
      ...w.members.map(m => ({ nama: m.nama, email: m.email, pin: m.pin, role: m.role }))],
    accounts: w.accounts,
    categories: [...document.querySelectorAll('#wCats input:checked')].map(i => DEFAULT_CATEGORIES[Number(i.dataset.cat)]),
    income: $('wIncSrc').value.trim() && parseRp($('wIncNom').value) > 0 ? { sumber: $('wIncSrc').value.trim(), nominal: parseRp($('wIncNom').value) } : null
  };
  try {
    progress('Membuat database…');
    const res = await createDatabase(data, t => { $('progressText').textContent = t; });
    await loadDb(res.id);
    await finishOpen();
    if (res.shareFailed.length) toast('Gagal membagikan ke: ' + res.shareFailed.join(', ') + '. Bagikan manual dari Google Sheets.');
    else toast('Database siap. Masukkan PIN kamu.');
  } catch (e) {
    showScreen('scrWizard'); showError('wizError', errMsg(e));
  }
}
function wizBack() {
  readWizLists();
  if (state.wiz.step === 0) return showChooser();
  wizGo(state.wiz.step - 1);
}

// ================= MIGRASI =================
async function migRun() {
  const name = $('migFamily').value.trim();
  if (!name) return showError('migError', 'Isi nama keluarga.');
  try {
    progress('Memperbarui database…');
    await migrateV1(name, t => { $('progressText').textContent = t; });
    await loadDb(db.id);
    await finishOpen();
    toast('Database diperbarui. Cadangan tersimpan di Google Drive.');
  } catch (e) {
    showScreen('scrMigrate'); showError('migError', errMsg(e));
  }
}

// ================= EVENT =================
const actions = {
  login, signOut,
  chooseNew: () => startWizard(),
  choosePick: () => pickDb(),
  openFound: el => openDb(el.dataset.id),
  wizNext, wizBack,
  wizAddMember: () => { readWizLists(); state.wiz.members.push({ nama: '', email: '', role: 'Member', pin: '' }); renderWizLists(); },
  wizDelMember: el => { readWizLists(); state.wiz.members.splice(Number(el.dataset.i), 1); renderWizLists(); },
  wizAddAccount: () => { readWizLists(); state.wiz.accounts.push({ nama: '', tipe: 'Bank', saldoAwal: 0 }); renderWizLists(); },
  wizDelAccount: el => { readWizLists(); state.wiz.accounts.splice(Number(el.dataset.i), 1); renderWizLists(); },
  migRun, migCancel: () => showChooser(),
  pin: el => pressPin(el.dataset.k),
  pinDel: () => { state.pin = state.pin.slice(0, -1); updatePinDots(); },
  reconnect, lock, switchDb,
  openMenu, closeMenu: () => $('menuModal').classList.remove('open'),
  toggleTheme: () => { const dark = !document.body.classList.contains('dark'); applyTheme(dark ? 'dark' : 'light', true); if (state.page === 'forecast' && db.id) renderForecast(); },
  refresh: () => run(async () => 'Data diperbarui.'),
  page: el => switchPage(el.dataset.page),
  txFilter: el => { state.txFilter = el.dataset.f; document.querySelectorAll('#txChips .chip').forEach(c => c.classList.toggle('active', c === el)); renderTx(); },
  openEntry: () => openEntry(),
  closeEntry: () => $('entryModal').classList.remove('open'),
  entryMode: el => setEntryMode(el.dataset.mode),
  saveTx: el => saveTx(el.dataset.keep === '1'),
  editTx: el => { const tx = L.transactionList(R()).find(t => t.txId === el.dataset.id); if (tx) openEntry(tx); },
  deleteTx: async el => {
    if (await confirmBox('Hapus transaksi?', 'Saldo rekening otomatis menyesuaikan. Data tetap tersimpan di spreadsheet dengan tanda "dihapus".', 'Hapus')) {
      run(() => L.deleteTransaction(el.dataset.id, state.user));
    }
  },
  budgetTab: el => { state.budgetTab = el.dataset.tab; renderBudgetPage(); },
  billFilter: el => { state.billFilter = el.dataset.f; renderBudgetPage(); },
  budgetDetail: el => budgetDetail(el.dataset.id),
  editBudget: el => editBudget(el.dataset.id),
  copyBudget: async () => {
    if (await confirmBox('Salin budget?', `Salin budget dari ${periodLabel(addMonths(state.budgetPeriod, -1))} ke ${periodLabel(state.budgetPeriod)}. Kategori yang sudah punya budget tidak diubah.`, 'Salin')) {
      run(() => L.copyBudgetFromLastMonth(state.budgetPeriod, state.user));
    }
  },
  openBillModal, payBill: el => payBill(el.dataset.id), editBill: el => editBill(el.dataset.id),
  deleteBill: async el => { if (await confirmBox('Hapus tagihan?', 'Tagihan ini dihapus dari daftar.', 'Hapus')) run(() => L.deleteBill(el.dataset.id, state.user)); },
  unpayBill: async el => {
    if (await confirmBox('Batalkan pembayaran?', 'Semua transaksi pembayaran tagihan ini akan dihapus dan saldo rekening kembali seperti semula.', 'Batalkan')) {
      run(() => L.unpayBill(el.dataset.id, state.user));
    }
  },
  openIncomeModal,
  deactivateIncome: async el => { if (await confirmBox('Nonaktifkan?', 'Sumber pemasukan ini tidak dipakai lagi untuk proyeksi.', 'Nonaktifkan')) run(() => L.deactivateIncome(el.dataset.id, state.user)); },
  simulate,
  openTargetModal: () => targetForm(null),
  editTarget: el => targetForm(el.dataset.id),
  targetAdd: el => targetAdjust(el.dataset.id, 1),
  targetSub: el => targetAdjust(el.dataset.id, -1),
  archiveTarget: async el => { closeForm(); if (await confirmBox('Arsipkan target?', 'Target disembunyikan dan dananya tidak lagi ditahan dari Safe-to-Spend.', 'Arsipkan')) run(() => L.archiveTarget(el.dataset.id, state.user)); },
  closeForm,
  submitForm: async () => {
    if (!state.formSubmit) return closeForm();
    const fn = state.formSubmit;
    setLoading(true); state.busy = true;
    try {
      const msg = await fn();
      if (msg === null) return; // form detail berganti ke form lain
      closeForm();
      await refreshData();
      if (msg) toast(msg);
    } catch (e) {
      if (e instanceof AuthError) $('reconnectBar').hidden = false;
      showError('formError', errMsg(e));
    } finally { setLoading(false); state.busy = false; }
  },
  confirmYes: () => { $('confirmModal').classList.remove('open'); state.confirmResolve?.(true); },
  confirmNo: () => { $('confirmModal').classList.remove('open'); state.confirmResolve?.(false); }
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const fn = actions[el.dataset.action];
  if (fn) { e.preventDefault(); fn(el, e); }
});
document.addEventListener('input', e => {
  if (e.target.matches('[data-rupiah]')) {
    const n = e.target.value.replace(/\D/g, '');
    e.target.value = n ? Number(n).toLocaleString('id-ID') : '';
  }
  if (e.target.id === 'txSearch') renderTx();
});
document.addEventListener('change', e => {
  if (e.target.id === 'budgetPeriodSelect') { state.budgetPeriod = e.target.value; renderBudgetPage(); }
});
// Tutup modal kecil saat klik latar belakang
['formModal', 'menuModal'].forEach(id => $(id).addEventListener('click', e => { if (e.target.id === id) $(id).classList.remove('open'); }));
$('entryModal').addEventListener('click', e => { if (e.target.id === 'entryModal') $('entryModal').classList.remove('open'); });
// Saat aplikasi dibuka lagi: muat ulang data agar perubahan anggota keluarga lain ikut terlihat
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.user && db.id && !state.busy) {
    if (hasToken()) run(async () => '', { reload: true });
    else $('reconnectBar').hidden = false;
  }
});

boot();
