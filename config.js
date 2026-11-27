// ==========================================================
// KONFIGURASI — isi 3 nilai ini dari Google Cloud Console
// (lihat Panduan Launching, langkah "Isi config.js")
// ==========================================================
export const CONFIG = {
  // OAuth 2.0 Client ID (tipe Web application), contoh: 1234-abcd.apps.googleusercontent.com
  CLIENT_ID: 'ISI_CLIENT_ID_DI_SINI',

  // API key (dibatasi ke Google Picker API + website kamu)
  API_KEY: 'ISI_API_KEY_DI_SINI',

  // Project number Google Cloud (angka saja), contoh: '123456789012'
  APP_ID: 'ISI_PROJECT_NUMBER_DI_SINI',

  // Nama aplikasi & nama file database yang dibuat di Drive pengguna
  APP_NAME: 'Family Finance',
  DB_FILE_NAME: 'Family Finance - Database',

  // Zona waktu tampilan
  TIMEZONE: 'Asia/Jakarta'
};

export const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'openid',
  'email',
  'profile'
].join(' ');
