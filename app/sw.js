// Deixa o app do funcionário abrir sem sinal. Rede primeiro (pega versão nova); sem rede, o cache.
// Só guarda arquivos do app: nunca respostas do Supabase nem o painel.
const CACHE = 'ponto-v1';
const ARQUIVOS = ['/', '/config.js', '/manifest.webmanifest', '/css/tokens.css', '/css/app.css',
  '/js/tema.js', '/js/app.js', '/js/aparelho.js', '/js/regras.js', '/img/icone.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(nomes => Promise.all(nomes.filter(n => n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !ARQUIVOS.includes(url.pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const r = await fetch(e.request, { signal: AbortSignal.timeout(4000) });
      if (r.ok) await cache.put(url.pathname, r.clone());
      return r;
    } catch {
      return (await cache.match(url.pathname)) ?? Response.error();
    }
  })());
});
