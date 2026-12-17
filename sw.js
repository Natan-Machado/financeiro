// O app mudou para /apps/. Este service worker se remove e recarrega a página,
// que redireciona para o endereço novo. Não apaga caches: eles são do mesmo site
// e o app novo também usa.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url);
})()));
