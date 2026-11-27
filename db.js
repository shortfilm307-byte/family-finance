// Lapisan database: skema spreadsheet, baca semua data, tulis baris, buat database baru, migrasi v1 -> v2.
import { sheets, drive } from './google.js';
import { CONFIG } from './config.js';
import { num, str, truthy, normDate, normPeriod, hashPin, randomSalt, newId, todayISO } from './util.js';

export const SCHEMA_VERSION = 2;

export const SCHEMA = {
  Config: ['Key', 'Value'],
  Users: ['UserID', 'Nama', 'Email', 'PinHash', 'Role', 'Status'],
  Accounts: ['AccountID', 'Nama', 'Tipe', 'SaldoAwal', 'Status'],
  Categories: ['CategoryID', 'Nama', 'Jenis', 'Prioritas', 'Ikon', 'Warna', 'Status'],
  Transactions: ['TxID', 'Tanggal', 'Jenis', 'Nominal', 'CategoryID', 'FromAcc', 'ToAcc', 'BillID_Ref', 'Catatan', 'CreatedBy', 'IsDeleted', 'CreatedAt'],
  Income_Config: ['ConfigID', 'Sumber', 'Jenis', 'Nominal', 'BerlakuMulai', 'Status'],
  Budgets: ['BudgetID', 'Periode', 'CategoryID', 'NominalBudget'],
  Planned_Bills: ['BillID', 'Periode', 'Nama', 'CategoryID', 'Nominal', 'JatuhTempo', 'Tipe', 'IsDeleted', 'LunasManual'],
  Targets: ['TargetID', 'Nama', 'AccountID', 'TargetNominal', 'Terkumpul', 'AlokasiBulanan', 'TargetTgl', 'Status']
};
const SHEET_NAMES = Object.keys(SCHEMA);

export const DEFAULT_CATEGORIES = [
  ['CAT-01', 'Cicilan & KPR', 'Pengeluaran', 'Wajib', 'home', '#dc2626'],
  ['CAT-02', 'Listrik, Air & Internet', 'Pengeluaran', 'Wajib', 'zap', '#ea580c'],
  ['CAT-03', 'Pendidikan & Anak', 'Pengeluaran', 'Wajib', 'book', '#d97706'],
  ['CAT-04', 'Makan & Belanja Dapur', 'Pengeluaran', 'Pokok', 'utensils', '#059669'],
  ['CAT-05', 'Transportasi & Bensin', 'Pengeluaran', 'Pokok', 'car', '#0284c7'],
  ['CAT-06', 'Kebutuhan Rumah Tangga', 'Pengeluaran', 'Pokok', 'shopping-bag', '#0d9488'],
  ['CAT-07', 'Kesehatan & Obat', 'Pengeluaran', 'Pokok', 'heart', '#e11d48'],
  ['CAT-08', 'Dana Darurat & Tabungan', 'Pengeluaran', 'Masa Depan', 'shield', '#4f46e5'],
  ['CAT-09', 'Jajan, Kopi & Hiburan', 'Pengeluaran', 'Fleksibel', 'coffee', '#8b5cf6'],
  ['CAT-10', 'Sosial & Sedekah', 'Pengeluaran', 'Fleksibel', 'gift', '#10b981'],
  ['CAT-11', 'Lain-lain', 'Pengeluaran', 'Fleksibel', 'more', '#64748b'],
  ['CAT-12', 'Gaji Pokok', 'Pemasukan', 'Tetap', 'briefcase', '#059669'],
  ['CAT-13', 'Bonus & Lembur', 'Pemasukan', 'Variabel', 'trending-up', '#10b981'],
  ['CAT-14', 'Usaha / Pendapatan Lain', 'Pemasukan', 'Variabel', 'plus-circle', '#0d9488']
];

// State database yang sedang dibuka
export const db = {
  id: null,
  title: '',
  headers: {},   // sheet -> [nama kolom kanonik]
  rows: {},      // sheet -> [{_row, kolom: nilai}]
  sheetIds: {},  // sheet -> sheetId numerik
  config: {}     // Key -> Value
};

function canon(sheet, h) {
  const s = str(h);
  const found = (SCHEMA[sheet] || []).find(c => c.toLowerCase() === s.toLowerCase());
  return found || s;
}

const q = name => `'${name}'`;

export async function loadDb(id) {
  const meta = await sheets.meta(id);
  db.id = id;
  db.title = meta.properties?.title || '';
  db.sheetIds = {};
  (meta.sheets || []).forEach(s => { db.sheetIds[s.properties.title] = s.properties.sheetId; });
  const present = SHEET_NAMES.filter(n => n in db.sheetIds);
  const res = present.length ? await sheets.batchGet(id, present.map(n => `${q(n)}!A1:Z`)) : { valueRanges: [] };
  db.headers = {}; db.rows = {};
  SHEET_NAMES.forEach(n => { db.headers[n] = [...SCHEMA[n]]; db.rows[n] = []; });
  (res.valueRanges || []).forEach((vr, i) => {
    const name = present[i];
    const values = vr.values || [];
    if (!values.length) return;
    db.headers[name] = values[0].map(h => canon(name, h));
    db.rows[name] = values.slice(1).map((r, idx) => {
      const o = { _row: idx + 2 };
      db.headers[name].forEach((h, c) => { o[h] = r[c] === undefined ? '' : r[c]; });
      return o;
    }).filter(o => db.headers[name].some(h => o[h] !== '' && o[h] !== null));
  });
  db.config = {};
  db.rows.Config.forEach(r => { if (str(r.Key)) db.config[str(r.Key)] = r.Value; });
  return db;
}

export function schemaVersion() {
  const v = num(db.config.schemaVersion);
  if (v) return v;
  // Database lama (v1) ditandai kolom PIN plaintext di sheet Users
  return db.headers.Users.includes('PIN') || db.headers.Accounts.includes('SaldoAktual') ? 1 : 0;
}

function toArray(sheet, obj) {
  return db.headers[sheet].map(h => {
    const v = obj[h];
    return v === undefined || v === null ? '' : v;
  });
}

export async function appendRows(sheet, objs) {
  if (!objs.length) return;
  await sheets.append(db.id, `${q(sheet)}!A1`, objs.map(o => toArray(sheet, o)));
}

// Perbarui baris yang sudah ada. Sebelum menulis, cek ID di kolom A masih sama
// (mencegah salah tulis kalau baris di spreadsheet digeser manual).
export async function updateRows(sheet, items) {
  if (!items.length) return;
  const idCol = db.headers[sheet][0];
  const check = await sheets.batchGet(db.id, items.map(it => `${q(sheet)}!A${it.row._row}`));
  (check.valueRanges || []).forEach((vr, i) => {
    const cur = str(vr.values?.[0]?.[0]);
    if (cur !== str(items[i].row[idCol])) {
      throw new Error('Data di spreadsheet berubah. Muat ulang lalu coba lagi.');
    }
  });
  await sheets.batchUpdateValues(db.id, items.map(it => ({
    range: `${q(sheet)}!A${it.row._row}`,
    values: [toArray(sheet, { ...it.row, ...it.changes })]
  })));
}

export async function setConfig(pairs) {
  const updates = [], appends = [];
  Object.entries(pairs).forEach(([k, v]) => {
    const row = db.rows.Config.find(r => str(r.Key) === k);
    if (row) updates.push({ row, changes: { Value: v } }); else appends.push({ Key: k, Value: v });
  });
  await updateRows('Config', updates);
  await appendRows('Config', appends);
}

function formatRequests(sheetIdMap) {
  const reqs = [];
  Object.entries(sheetIdMap).forEach(([name, sheetId]) => {
    if (!SCHEMA[name]) return;
    reqs.push({
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { backgroundColor: { red: 0.024, green: 0.373, blue: 0.275 }, textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } } } },
        fields: 'userEnteredFormat(backgroundColor,textFormat)'
      }
    });
    reqs.push({ updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } });
  });
  return reqs;
}

// ---------- Buat database baru ----------
// data: { familyName, users:[{nama,email,pin,role}], accounts:[{nama,tipe,saldoAwal}], categories:[row], income:{sumber,nominal}|null }
export async function createDatabase(data, onStep = () => {}) {
  onStep('Membuat spreadsheet di Google Drive…');
  const created = await sheets.create({
    properties: { title: `${CONFIG.DB_FILE_NAME} (${data.familyName})`, locale: 'id_ID', timeZone: CONFIG.TIMEZONE },
    sheets: SHEET_NAMES.map(title => ({ properties: { title } }))
  });
  const id = created.spreadsheetId;
  const sheetIdMap = {};
  created.sheets.forEach(s => { sheetIdMap[s.properties.title] = s.properties.sheetId; });

  onStep('Menyiapkan data awal…');
  const salt = randomSalt();
  const now = new Date().toISOString();
  const users = [];
  for (let i = 0; i < data.users.length; i++) {
    const u = data.users[i];
    users.push(['USR-' + String(i + 1).padStart(2, '0'), u.nama, u.email || '', await hashPin(u.pin, salt), u.role, 'Aktif']);
  }
  const values = {
    Config: [['schemaVersion', SCHEMA_VERSION], ['familyName', data.familyName], ['pinSalt', salt],
      ['currency', 'IDR'], ['warnThreshold', 500000], ['createdAt', now]],
    Users: users,
    Accounts: data.accounts.map((a, i) => ['ACC-' + String(i + 1).padStart(2, '0'), a.nama, a.tipe, Number(a.saldoAwal) || 0, 'Aktif']),
    Categories: data.categories.map(c => [...c, 'Aktif']),
    Transactions: [], Budgets: [], Planned_Bills: [], Targets: [],
    Income_Config: data.income ? [[newId('INC'), data.income.sumber, 'Tetap', Number(data.income.nominal) || 0, todayISO().slice(0, 7), 'Aktif']] : []
  };
  await sheets.batchUpdateValues(id, SHEET_NAMES.map(n => ({
    range: `${q(n)}!A1`, values: [SCHEMA[n], ...values[n]]
  })));
  await sheets.batchUpdate(id, formatRequests(sheetIdMap));

  onStep('Menandai database…');
  await drive.tag(id);

  const toShare = data.users.map(u => str(u.email)).filter(Boolean);
  const shareFailed = [];
  for (const email of toShare.slice(1)) { // pengguna pertama = pemilik
    onStep('Membagikan ke ' + email + '…');
    try { await drive.share(id, email); } catch (e) { shareFailed.push(email); }
  }
  return { id, shareFailed };
}

// ---------- Migrasi database lama (v1, dari versi Apps Script) ke v2 ----------
export async function migrateV1(familyName, onStep = () => {}) {
  onStep('Membuat salinan cadangan…');
  const backup = await drive.copy(db.id, `${db.title || 'Family Finance'} (cadangan sebelum migrasi ${todayISO()})`);

  onStep('Menyusun data versi baru…');
  const values = await buildV1Values(db.rows, familyName, randomSalt(), backup.id);
  return writeMigrated(values, onStep, backup.id);
}

export async function buildV1Values(R, familyName, salt, backupId = '') {

  const users = [];
  for (const u of R.Users) {
    let pin = u.PIN;
    pin = typeof pin === 'number' ? String(Math.trunc(pin)).padStart(4, '0') : str(pin);
    users.push(['UserID', 'Nama'].map(k => str(u[k])).concat([str(u.Email), pin ? await hashPin(pin, salt) : '', str(u.Role) || 'Member', str(u.Status) || 'Aktif']));
  }

  // Transaksi: normalisasi; transfer lama ke 'TARGET' dibatalkan (target kini label, uang tetap di rekening)
  const targetOut = {}; const targetAcc = {};
  const txs = R.Transactions.map(t => {
    const jenis = str(t.Jenis);
    let isDel = truthy(t.IsDeleted);
    let catatan = str(t.Catatan);
    let fromAcc = str(t.FromAcc), toAcc = str(t.ToAcc);
    if (jenis === 'Transfer' && toAcc === 'TARGET' && !isDel) {
      isDel = true;
      catatan += ' [migrasi: target tabungan kini penanda, uang tetap di rekening]';
      targetOut[fromAcc] = (targetOut[fromAcc] || 0) + num(t.Nominal);
      const nm = catatan.replace(/^Tabungan Target:\s*/, '').replace(/\s*\[migrasi.*$/, '');
      if (!targetAcc[nm]) targetAcc[nm] = fromAcc;
    }
    if (jenis === 'Pengeluaran') toAcc = '';
    if (jenis === 'Pemasukan') fromAcc = '';
    return {
      TxID: str(t.TxID), Tanggal: normDate(t.Tanggal), Jenis: jenis, Nominal: num(t.Nominal),
      CategoryID: str(t.CategoryID), FromAcc: fromAcc, ToAcc: toAcc, BillID_Ref: str(t.BillID_Ref),
      Catatan: catatan, CreatedBy: str(t.CreatedBy), IsDeleted: isDel, CreatedAt: str(t.CreatedAt)
    };
  });
  const net = {};
  txs.forEach(t => {
    if (t.IsDeleted) return;
    if (t.Jenis === 'Pengeluaran') net[t.FromAcc] = (net[t.FromAcc] || 0) - t.Nominal;
    if (t.Jenis === 'Pemasukan') net[t.ToAcc] = (net[t.ToAcc] || 0) + t.Nominal;
    if (t.Jenis === 'Transfer') {
      net[t.FromAcc] = (net[t.FromAcc] || 0) - t.Nominal;
      net[t.ToAcc] = (net[t.ToAcc] || 0) + t.Nominal;
    }
  });

  // Saldo kini dihitung dari SaldoAwal + transaksi. SaldoAwal disesuaikan agar saldo hari ini
  // sama dengan SaldoAktual lama (+ uang yang dulu "dipindah" ke target).
  const accounts = R.Accounts.map(a => {
    const id = str(a.AccountID);
    const aktual = a.SaldoAktual !== undefined && a.SaldoAktual !== '' ? num(a.SaldoAktual) : num(a.SaldoAwal) + (net[id] || 0);
    const saldoAwal = Math.round((aktual + (targetOut[id] || 0) - (net[id] || 0)) * 100) / 100;
    return [id, str(a.Nama), str(a.Tipe), saldoAwal, str(a.Status) || 'Aktif'];
  });

  const cats = R.Categories.map(c => [str(c.CategoryID), str(c.Nama), str(c.Jenis), str(c.Prioritas), str(c.Ikon), str(c.Warna), str(c.Status) || 'Aktif']);

  const paidByBill = {};
  txs.forEach(t => { if (!t.IsDeleted && t.BillID_Ref) paidByBill[t.BillID_Ref] = (paidByBill[t.BillID_Ref] || 0) + t.Nominal; });
  const bills = R.Planned_Bills.map(b => {
    const id = str(b.BillID);
    const oldPaid = str(b.Status) === 'Paid';
    const lunasManual = oldPaid && (paidByBill[id] || 0) < num(b.Nominal);
    return [id, normPeriod(b.Periode), str(b.Nama), str(b.CategoryID), num(b.Nominal), normDate(b.JatuhTempo), str(b.Tipe) || 'Rutin',
      truthy(b.IsDeleted), lunasManual || truthy(b.LunasManual)];
  });

  const budgetMap = new Map();
  R.Budgets.forEach(b => {
    const p = normPeriod(b.Periode), c = str(b.CategoryID);
    if (!p || !c) return;
    budgetMap.set(p + '|' + c, [str(b.BudgetID) || newId('BUD'), p, c, num(b.NominalBudget)]);
  });

  const income = R.Income_Config.map(i => [str(i.ConfigID), str(i.Sumber), str(i.Jenis) || 'Tetap', num(i.Nominal), normPeriod(i.BerlakuMulai), str(i.Status) || 'Aktif']);

  const targets = R.Targets.map(t => [str(t.TargetID), str(t.Nama), str(t.AccountID) || targetAcc[str(t.Nama)] || '',
    num(t.TargetNominal), num(t.Terkumpul), num(t.AlokasiBulanan), normDate(t.TargetTgl), str(t.Status) || 'Aktif']);

  const values = {
    Config: [['schemaVersion', SCHEMA_VERSION], ['familyName', familyName], ['pinSalt', salt], ['currency', 'IDR'],
      ['warnThreshold', 500000], ['createdAt', new Date().toISOString()], ['migratedFrom', 'v1 ' + todayISO()], ['backupFileId', backupId]],
    Users: users,
    Accounts: accounts,
    Categories: cats,
    Transactions: txs.map(t => SCHEMA.Transactions.map(k => t[k])),
    Income_Config: income,
    Budgets: [...budgetMap.values()],
    Planned_Bills: bills,
    Targets: targets
  };
  return values;
}

async function writeMigrated(values, onStep, backupId) {
  onStep('Menulis struktur baru…');
  const missing = SHEET_NAMES.filter(n => !(n in db.sheetIds));
  if (missing.length) {
    const res = await sheets.batchUpdate(db.id, missing.map(title => ({ addSheet: { properties: { title } } })));
    res.replies.forEach((r, i) => { db.sheetIds[missing[i]] = r.addSheet.properties.sheetId; });
  }
  await sheets.batchClear(db.id, SHEET_NAMES.map(n => `${q(n)}!A1:Z`));
  await sheets.batchUpdateValues(db.id, SHEET_NAMES.map(n => ({ range: `${q(n)}!A1`, values: [SCHEMA[n], ...values[n]] })));
  const fmt = {}; SHEET_NAMES.forEach(n => { fmt[n] = db.sheetIds[n]; });
  await sheets.batchUpdate(db.id, formatRequests(fmt));
  await drive.tag(db.id);
  return { backupId };
}

// Hanya untuk pengujian: membangun nilai migrasi tanpa menulis ke Google.
export const _test = { canon, toArray };
