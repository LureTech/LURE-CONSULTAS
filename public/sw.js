// Service worker do Lure Consultas: deixa o app instalável e abre a tela mesmo sem internet.
// Consultas (/api) sempre vão para a rede: nunca guardamos dado de cliente em cache.
const VERSAO = 'lure-consultas-v3';
const SHELL = ['/', '/manifest.webmanifest', '/lure-logo-branco.png', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSAO).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSAO).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // Página: rede primeiro (pega atualizações), cache se estiver offline.
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open(VERSAO).then((k) => k.put('/', c)); return r; }).catch(() => caches.match('/')));
    return;
  }
  // Arquivos estáticos: cache primeiro.
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request).then((resp) => { const c = resp.clone(); caches.open(VERSAO).then((k) => k.put(e.request, c)); return resp; })));
});
