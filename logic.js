// Logika bisnis Family Finance (pengganti Code.gs).
// Bagian "HITUNG" murni (hanya membaca data); bagian "AKSI" menulis ke spreadsheet.
import { db, appendRows, updateRows } from './db.js';
import { num, str, truthy, normDate, normPeriod, addMonths, todayISO, currentPeriod, newId, hashPin } from './util.js';

const isActive = r => str(r.Status).toLowerCase() === 'aktif';

// ======================= HITUNG =======================

export function accountsWithBalance(R) {
  const net = {};
  R.Transactions.forEach(t => {
    if (truthy(t.IsDeleted)) return;
    const n = num(t.Nominal), j = str(t.Jenis), f = str(t.FromAcc), to = str(t.ToAcc);
    if (j === 'Pengeluaran') net[f] = (net[f] || 0) - n;
    else if (j === 'Pemasukan') net[to] = (net[to] || 0) + n;
    else if (j === 'Transfer') { net[f] = (net[f] || 0) - n; net[to] = (net[to] || 0) + n; }
  });
  return R.Accounts.filter(isActive).map(a => {
    const id = str(a.AccountID);
    return { id, nama: str(a.Nama), tipe: str(a.Tipe), saldoAwal: num(a.SaldoAwal), saldo: Math.round((num(a.SaldoAwal) + (net[id] || 0)) * 100) / 100 };
  });
}

export function categoryList(R, { includeInactive = false } = {}) {
  return R.Categories.filter(c => includeInactive || !str(c.Status) || isActive(c)).map(c => ({
    id: str(c.CategoryID), nama: str(c.Nama), jenis: str(c.Jenis), prioritas: str(c.Prioritas),
    ikon: str(c.Ikon), warna: str(c.Warna) || '#64748b'
  }));
}

export function transactionList(R) {
  const accs = {}; R.Accounts.forEach(a => { accs[str(a.AccountID)] = str(a.Nama); });
  const cats = {}; categoryList(R, { includeInactive: true }).forEach(c => { cats[c.id] = c; });
  return R.Transactions.filter(t => !truthy(t.IsDeleted) && str(t.TxID)).map(t => {
    const jenis = str(t.Jenis), catId = str(t.CategoryID), tanggal = normDate(t.Tanggal);
    const cat = cats[catId];
    return {
      txId: str(t.TxID), tanggal, periode: tanggal.slice(0, 7), jenis, nominal: num(t.Nominal),
      categoryId: catId,
      categoryNama: cat ? cat.nama : (jenis === 'Transfer' ? 'Transfer Rekening' : 'Umum'),
      categoryWarna: cat ? cat.warna : '#0284c7',
      fromAcc: str(t.FromAcc), fromAccNama: accs[str(t.FromAcc)] || '-',
      toAcc: str(t.ToAcc), toAccNama: accs[str(t.ToAcc)] || '-',
      billIdRef: str(t.BillID_Ref), catatan: str(t.Catatan), createdBy: str(t.CreatedBy), createdAt: str(t.CreatedAt)
    };
  }).sort((a, b) => (b.tanggal + b.createdAt + b.txId).localeCompare(a.tanggal + a.createdAt + a.txId));
}

function paidByBill(R) {
  const m = {};
  R.Transactions.forEach(t => {
    if (truthy(t.IsDeleted)) return;
    const ref = str(t.BillID_Ref);
    if (ref) m[ref] = (m[ref] || 0) + num(t.Nominal);
  });
  return m;
}

export function billList(R, period = null) {
  const paid = paidByBill(R);
  return R.Planned_Bills.filter(b => !truthy(b.IsDeleted) && str(b.BillID))
    .map(b => {
      const nominal = num(b.Nominal), terbayar = paid[str(b.BillID)] || 0;
      const lunasManual = truthy(b.LunasManual);
      const sisa = lunasManual ? 0 : Math.max(0, nominal - terbayar);
      return {
        billId: str(b.BillID), periode: normPeriod(b.Periode), nama: str(b.Nama), categoryId: str(b.CategoryID),
        nominal, jatuhTempo: normDate(b.JatuhTempo), tipe: str(b.Tipe), terbayar, sisa,
        status: sisa <= 0 ? 'Paid' : 'Unpaid', lunasManual
      };
    })
    .filter(b => !period || b.periode === period)
    .sort((a, b) => a.jatuhTempo.localeCompare(b.jatuhTempo));
}

export function realisasiByCat(R, period) {
  const m = {};
  R.Transactions.forEach(t => {
    if (truthy(t.IsDeleted) || str(t.Jenis) !== 'Pengeluaran') return;
    if (normDate(t.Tanggal).slice(0, 7) !== period) return;
    const c = str(t.CategoryID);
    m[c] = (m[c] || 0) + num(t.Nominal);
  });
  return m;
}

export function budgetList(R, period) {
  return R.Budgets.filter(b => normPeriod(b.Periode) === period).map(b => ({
    budgetId: str(b.BudgetID), periode: period, categoryId: str(b.CategoryID), nominal: num(b.NominalBudget)
  }));
}

export function incomeList(R) {
  return R.Income_Config.filter(isActive).map(i => ({
    configId: str(i.ConfigID), sumber: str(i.Sumber), jenis: str(i.Jenis), nominal: num(i.Nominal), berlakuMulai: normPeriod(i.BerlakuMulai)
  }));
}

export function targetList(R) {
  const accs = {}; R.Accounts.forEach(a => { accs[str(a.AccountID)] = str(a.Nama); });
  return R.Targets.filter(t => !str(t.Status) || isActive(t)).map(t => ({
    targetId: str(t.TargetID), nama: str(t.Nama), accountId: str(t.AccountID), accountNama: accs[str(t.AccountID)] || '-',
    targetNominal: num(t.TargetNominal), terkumpul: num(t.Terkumpul), alokasiBulanan: num(t.AlokasiBulanan), targetTgl: normDate(t.TargetTgl)
  }));
}

export function dashboard(R, period = currentPeriod()) {
  const accounts = accountsWithBalance(R);
  const totalSaldo = accounts.reduce((s, a) => s + a.saldo, 0);
  let totalMasuk = 0, totalKeluar = 0;
  R.Transactions.forEach(t => {
    if (truthy(t.IsDeleted) || normDate(t.Tanggal).slice(0, 7) !== period) return;
    if (str(t.Jenis) === 'Pemasukan') totalMasuk += num(t.Nominal);
    if (str(t.Jenis) === 'Pengeluaran') totalKeluar += num(t.Nominal);
  });
  const kewajibanBelumBayar = billList(R, period).reduce((s, b) => s + b.sisa, 0);
  const actual = realisasiByCat(R, period);
  const cats = {}; categoryList(R, { includeInactive: true }).forEach(c => { cats[c.id] = c; });
  let sisaAlokasiPrioritas = 0;
  budgetList(R, period).forEach(b => {
    const c = cats[b.categoryId];
    if (c && ['Wajib', 'Pokok', 'Masa Depan'].includes(c.prioritas)) {
      sisaAlokasiPrioritas += Math.max(0, b.nominal - (actual[b.categoryId] || 0));
    }
  });
  const danaTarget = targetList(R).reduce((s, t) => s + Math.max(0, t.terkumpul), 0);
  const safeToSpend = totalSaldo - kewajibanBelumBayar - sisaAlokasiPrioritas - danaTarget;
  return { periode: period, accounts, summary: { totalSaldo, totalMasuk, totalKeluar, kewajibanBelumBayar, sisaAlokasiPrioritas, danaTarget, safeToSpend } };
}

export function budgetSummary(R, period) {
  const budgets = budgetList(R, period);
  const real = realisasiByCat(R, period);
  const bills = billList(R, period);
  const income = incomeList(R);
  const totalBudget = budgets.reduce((s, b) => s + b.nominal, 0);
  const totalRealisasi = Object.values(real).reduce((s, v) => s + v, 0);
  return {
    periode: period, budgets, realisasiByCat: real, bills, incomeConfig: income,
    summary: {
      totalBudget, totalRealisasi, sisaBudget: totalBudget - totalRealisasi,
      totalTagihanBelum: bills.reduce((s, b) => s + b.sisa, 0),
      totalIncomeBulanan: income.reduce((s, c) => s + c.nominal, 0)
    }
  };
}

export function forecast(R, period = currentPeriod()) {
  const estIncome = incomeList(R).reduce((s, c) => s + c.nominal, 0);
  const estOutcome = budgetList(R, period).reduce((s, b) => s + b.nominal, 0);
  const map = {};
  R.Transactions.forEach(t => {
    if (truthy(t.IsDeleted)) return;
    const p = normDate(t.Tanggal).slice(0, 7);
    map[p] = map[p] || { in: 0, out: 0 };
    if (str(t.Jenis) === 'Pemasukan') map[p].in += num(t.Nominal);
    if (str(t.Jenis) === 'Pengeluaran') map[p].out += num(t.Nominal);
  });
  const history = [];
  for (let i = 5; i >= 0; i--) {
    const p = addMonths(period, -i);
    history.push({ periode: p, masuk: map[p]?.in || 0, keluar: map[p]?.out || 0 });
  }
  const currentSaldo = accountsWithBalance(R).reduce((s, a) => s + a.saldo, 0);
  return { periode: period, currentSaldo, estIncome, estOutcome, history };
}

export function availablePeriods(R) {
  const set = new Set([currentPeriod()]);
  const add = v => { const p = normPeriod(v); if (/^\d{4}-\d{2}$/.test(p)) set.add(p); };
  R.Transactions.forEach(t => add(t.Tanggal));
  R.Budgets.forEach(b => add(b.Periode));
  R.Planned_Bills.forEach(b => { if (!truthy(b.IsDeleted)) add(b.Periode); });
  set.add(addMonths(currentPeriod(), 1));
  return [...set].sort().reverse();
}

export function activeUsers(R) {
  return R.Users.filter(isActive).map(u => ({ userId: str(u.UserID), nama: str(u.Nama), role: str(u.Role), pinHash: str(u.PinHash), email: str(u.Email) }));
}

export async function verifyPin(R, config, pin) {
  const hash = await hashPin(pin, str(config.pinSalt));
  const u = activeUsers(R).find(x => x.pinHash === hash);
  return u ? { userId: u.userId, nama: u.nama, role: u.role } : null;
}

// ======================= AKSI =======================

function requireUser(user) { if (!user) throw new Error('Sesi habis, masukkan PIN lagi.'); }
function requireAdmin(user) {
  requireUser(user);
  if (user.role !== 'Admin') throw new Error('Hanya Admin yang boleh melakukan aksi ini.');
}
const findRow = (sheet, col, id) => db.rows[sheet].find(r => str(r[col]) === str(id));

function validateTx(p) {
  const nominal = num(p.nominal);
  if (!nominal || nominal <= 0) throw new Error('Nominal harus lebih dari 0.');
  if (!['Pengeluaran', 'Pemasukan', 'Transfer'].includes(p.jenis)) throw new Error('Jenis transaksi tidak valid.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.tanggal || '')) throw new Error('Tanggal tidak valid.');
  if (p.jenis === 'Pengeluaran' && !p.fromAcc) throw new Error('Pilih rekening sumber.');
  if (p.jenis === 'Pemasukan' && !p.toAcc) throw new Error('Pilih rekening tujuan.');
  if (p.jenis === 'Transfer' && (!p.fromAcc || !p.toAcc || p.fromAcc === p.toAcc)) throw new Error('Rekening asal dan tujuan transfer harus berbeda.');
  if (p.jenis !== 'Transfer' && !p.categoryId) throw new Error('Pilih kategori.');
  return {
    Tanggal: p.tanggal, Jenis: p.jenis, Nominal: nominal,
    CategoryID: p.jenis === 'Transfer' ? 'TRANSFER' : p.categoryId,
    FromAcc: p.jenis === 'Pemasukan' ? '' : p.fromAcc,
    ToAcc: p.jenis === 'Pengeluaran' ? '' : p.toAcc,
    Catatan: str(p.catatan)
  };
}

export async function saveTransaction(p, user) {
  requireUser(user);
  const row = { TxID: newId('TX'), ...validateTx(p), BillID_Ref: '', CreatedBy: user.nama, IsDeleted: false, CreatedAt: new Date().toISOString() };
  await appendRows('Transactions', [row]);
  return 'Transaksi berhasil disimpan!';
}

export async function editTransaction(txId, p, user) {
  requireUser(user);
  if (!['Admin', 'Member'].includes(user.role)) throw new Error('Role tidak diizinkan mengedit.');
  const row = findRow('Transactions', 'TxID', txId);
  if (!row || truthy(row.IsDeleted)) throw new Error('Transaksi tidak ditemukan.');
  await updateRows('Transactions', [{ row, changes: validateTx(p) }]);
  return 'Transaksi diperbarui.';
}

export async function deleteTransaction(txId, user) {
  requireAdmin(user);
  const row = findRow('Transactions', 'TxID', txId);
  if (!row || truthy(row.IsDeleted)) throw new Error('Transaksi tidak ditemukan.');
  await updateRows('Transactions', [{ row, changes: { IsDeleted: true, Catatan: str(row.Catatan) + ' [Dihapus oleh ' + user.nama + ']' } }]);
  return 'Transaksi dihapus, saldo otomatis menyesuaikan.';
}

export async function saveBudget(period, categoryId, nominal, user) {
  requireAdmin(user);
  nominal = num(nominal);
  if (!categoryId) throw new Error('Kategori wajib dipilih.');
  if (nominal < 0) throw new Error('Nominal budget tidak valid.');
  const row = db.rows.Budgets.find(b => normPeriod(b.Periode) === period && str(b.CategoryID) === categoryId);
  if (row) await updateRows('Budgets', [{ row, changes: { Periode: period, NominalBudget: nominal } }]);
  else await appendRows('Budgets', [{ BudgetID: newId('BUD'), Periode: period, CategoryID: categoryId, NominalBudget: nominal }]);
  return 'Budget disimpan.';
}

export async function copyBudgetFromLastMonth(period, user) {
  requireAdmin(user);
  const prev = addMonths(period, -1);
  const existing = new Set(budgetList(db.rows, period).map(b => b.categoryId));
  const rows = budgetList(db.rows, prev).filter(b => !existing.has(b.categoryId))
    .map(b => ({ BudgetID: newId('BUD'), Periode: period, CategoryID: b.categoryId, NominalBudget: b.nominal }));
  await appendRows('Budgets', rows);
  return rows.length + ' budget disalin dari ' + prev + '.';
}

export async function generateBills(p, user) {
  requireAdmin(user);
  const nama = str(p.nama), nominal = num(p.nominal);
  const total = Math.min(120, Math.max(1, Math.trunc(num(p.totalBulan)) || 12));
  const hari = Math.min(28, Math.max(1, Math.trunc(num(p.jatuhTempoHari)) || 1));
  if (!nama || !p.categoryId || nominal <= 0) throw new Error('Nama, kategori, dan nominal wajib diisi.');
  const base = newId('BILL');
  const rows = [];
  for (let n = 0; n < total; n++) {
    const per = addMonths(p.periodeMulai || currentPeriod(), n);
    rows.push({
      BillID: `${base}-${n}`, Periode: per, Nama: total > 1 && p.tipe === 'Cicilan' ? `${nama} (${n + 1}/${total})` : nama,
      CategoryID: p.categoryId, Nominal: nominal, JatuhTempo: `${per}-${String(hari).padStart(2, '0')}`,
      Tipe: p.tipe === 'Cicilan' ? 'Cicilan' : 'Rutin', IsDeleted: false, LunasManual: false
    });
  }
  await appendRows('Planned_Bills', rows);
  return rows.length + ' tagihan berhasil dibuat.';
}

export async function payBill(billId, { fromAcc, nominal, tanggal }, user) {
  requireUser(user);
  const bill = billList(db.rows).find(b => b.billId === billId);
  if (!bill) throw new Error('Tagihan tidak ditemukan.');
  nominal = num(nominal);
  if (bill.sisa <= 0) throw new Error('Tagihan ini sudah lunas.');
  if (nominal <= 0) throw new Error('Nominal bayar tidak valid.');
  if (nominal > bill.sisa) throw new Error('Nominal melebihi sisa tagihan.');
  if (!fromAcc) throw new Error('Pilih rekening sumber.');
  await appendRows('Transactions', [{
    TxID: newId('TX'), Tanggal: tanggal || todayISO(), Jenis: 'Pengeluaran', Nominal: nominal, CategoryID: bill.categoryId,
    FromAcc: fromAcc, ToAcc: '', BillID_Ref: billId, Catatan: 'Bayar tagihan: ' + bill.nama, CreatedBy: user.nama,
    IsDeleted: false, CreatedAt: new Date().toISOString()
  }]);
  const sisa = bill.sisa - nominal;
  return sisa > 0 ? `Terbayar sebagian. Sisa ${sisa.toLocaleString('id-ID')}.` : 'Tagihan lunas.';
}

export async function unpayBill(billId, user) {
  requireAdmin(user);
  const bill = findRow('Planned_Bills', 'BillID', billId);
  if (!bill) throw new Error('Tagihan tidak ditemukan.');
  const txs = db.rows.Transactions.filter(t => str(t.BillID_Ref) === billId && !truthy(t.IsDeleted));
  await updateRows('Transactions', txs.map(row => ({ row, changes: { IsDeleted: true, Catatan: str(row.Catatan) + ' [Dibatalkan oleh ' + user.nama + ']' } })));
  if (truthy(bill.LunasManual)) await updateRows('Planned_Bills', [{ row: bill, changes: { LunasManual: false } }]);
  return `Pembayaran dibatalkan (${txs.length} transaksi), saldo kembali.`;
}

export async function updateBill(billId, { nama, nominal }, user) {
  requireAdmin(user);
  const row = findRow('Planned_Bills', 'BillID', billId);
  if (!row) throw new Error('Tagihan tidak ditemukan.');
  if (!str(nama) || num(nominal) <= 0) throw new Error('Nama dan nominal wajib diisi.');
  await updateRows('Planned_Bills', [{ row, changes: { Nama: str(nama), Nominal: num(nominal) } }]);
  return 'Tagihan diperbarui.';
}

export async function deleteBill(billId, user) {
  requireAdmin(user);
  const row = findRow('Planned_Bills', 'BillID', billId);
  if (!row) throw new Error('Tagihan tidak ditemukan.');
  const b = billList(db.rows).find(x => x.billId === billId);
  if (b && b.terbayar > 0) throw new Error('Batalkan pembayarannya dulu sebelum menghapus.');
  await updateRows('Planned_Bills', [{ row, changes: { IsDeleted: true } }]);
  return 'Tagihan dihapus.';
}

export async function saveIncome({ sumber, jenis, nominal, berlakuMulai }, user) {
  requireAdmin(user);
  sumber = str(sumber); nominal = num(nominal);
  if (!sumber || nominal <= 0) throw new Error('Sumber dan nominal wajib diisi.');
  const olds = db.rows.Income_Config.filter(r => str(r.Sumber).toLowerCase() === sumber.toLowerCase() && isActive(r));
  await updateRows('Income_Config', olds.map(row => ({ row, changes: { Status: 'Nonaktif' } })));
  await appendRows('Income_Config', [{ ConfigID: newId('INC'), Sumber: sumber, Jenis: jenis || 'Tetap', Nominal: nominal, BerlakuMulai: berlakuMulai || currentPeriod(), Status: 'Aktif' }]);
  return 'Pemasukan disimpan.';
}

export async function deactivateIncome(configId, user) {
  requireAdmin(user);
  const row = findRow('Income_Config', 'ConfigID', configId);
  if (!row) throw new Error('Data tidak ditemukan.');
  await updateRows('Income_Config', [{ row, changes: { Status: 'Nonaktif' } }]);
  return 'Sumber pemasukan dinonaktifkan.';
}

export async function saveTarget(p, user) {
  requireAdmin(user);
  const nama = str(p.nama), targetNominal = num(p.targetNominal);
  if (!nama || targetNominal <= 0) throw new Error('Nama dan nominal target wajib diisi.');
  const data = { Nama: nama, AccountID: p.accountId || '', TargetNominal: targetNominal, AlokasiBulanan: num(p.alokasiBulanan), TargetTgl: p.targetTgl || '' };
  const row = p.targetId ? findRow('Targets', 'TargetID', p.targetId) : null;
  if (row) await updateRows('Targets', [{ row, changes: data }]);
  else await appendRows('Targets', [{ TargetID: newId('TGT'), ...data, Terkumpul: 0, Status: 'Aktif' }]);
  return 'Target disimpan.';
}

// Target = penanda (label). Tidak ada uang yang dipindah; saldo rekening tetap.
export async function adjustTarget(targetId, delta, user) {
  requireUser(user);
  const row = findRow('Targets', 'TargetID', targetId);
  if (!row) throw new Error('Target tidak ditemukan.');
  delta = num(delta);
  if (!delta) throw new Error('Nominal tidak valid.');
  const baru = num(row.Terkumpul) + delta;
  if (baru < 0) throw new Error('Dana target tidak boleh minus.');
  await updateRows('Targets', [{ row, changes: { Terkumpul: baru } }]);
  return delta > 0 ? 'Dana target ditambahkan (uang tetap di rekening).' : 'Dana target dikurangi.';
}

export async function archiveTarget(targetId, user) {
  requireAdmin(user);
  const row = findRow('Targets', 'TargetID', targetId);
  if (!row) throw new Error('Target tidak ditemukan.');
  await updateRows('Targets', [{ row, changes: { Status: 'Selesai' } }]);
  return 'Target diarsipkan.';
}
