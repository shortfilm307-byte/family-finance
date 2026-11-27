// Service worker: simpan "kerangka" aplikasi agar cepat dibuka & bisa di-install.
// Data keuangan TIDAK disimpan di sini; selalu diambil langsung dari Google Sheets.
// Setiap kali kamu mengubah file aplikasi, naikkan angka VERSI di bawah.
const VERSI = 'ff-v1.0.0';
const SHELL = [
  './', './index.html', './privacy.html', './manifest.json', './css/style.css',
  './js/app.js', './js/config.js', './js/db.js', './js/google.js', './js/logic.js', './js/util.js',
  './icons/icon-192.png', './icons/icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSI).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSI).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return; // Google API & CDN: langsung ke jaringan
  // Network-first untuk file aplikasi: versi terbaru dipakai saat online, cache saat offline.
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSI).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html')))
  );
});
