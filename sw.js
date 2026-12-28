// 離線快取：app 本體先用快取，每日資料先抓網路、失敗才用快取
const VER = 'v37';
const SHELL = ['./', 'index.html', 'sync.js', 'manifest.webmanifest', 'icons/allen-icon-192.png', 'icons/allen-icon-512.png', 'icons/allen-apple-touch-icon.png', 'data/drills.json', 'data/tax.json'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open('shell-' + VER).then(c => c.addAll(SHELL.map(x => new Request(x, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => !k.endsWith(VER) && k !== 'life').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.includes('/data/') || e.request.mode === 'navigate') {
    // 網路優先：拿到新的就更新快取
    // 不用瀏覽器快取，確保拿到剛部署的新版
    const req = e.request.mode === 'navigate' ? new Request(u.href, { cache: 'no-store' }) : new Request(e.request, { cache: 'no-store' });
    e.respondWith(fetch(req).then(r => {
      const copy = r.clone();
      caches.open('data-' + VER).then(c => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
    return;
  }
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});
self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });
