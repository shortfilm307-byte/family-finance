# Family Finance

Aplikasi keuangan keluarga (PWA). Login dengan Google, database otomatis dibuat sebagai Google Sheets di Drive pengguna.

## Isi folder
| File | Fungsi |
| --- | --- |
| `index.html` | Halaman aplikasi |
| `css/style.css` | Tampilan |
| `js/config.js` | **Wajib diisi**: CLIENT_ID, API_KEY, APP_ID dari Google Cloud |
| `js/app.js` | Alur layar, PIN, wizard, render |
| `js/logic.js` | Perhitungan saldo, anggaran, tagihan, proyeksi, target |
| `js/db.js` | Struktur spreadsheet, buat database baru, migrasi database lama |
| `js/google.js` | Login Google, Sheets API, Drive API, Google Picker |
| `js/util.js` | Format rupiah, tanggal, hash PIN |
| `manifest.json`, `sw.js`, `icons/` | Supaya bisa di-install di HP |
| `privacy.html` | Kebijakan privasi (wajib untuk login Google) |

## Update aplikasi
Setiap kali mengubah file, naikkan `VERSI` di `sw.js` (misalnya `ff-v1.0.1`) supaya HP pengguna mengambil versi baru.

Panduan lengkap: lihat dokumen "Panduan Launching Family Finance".
