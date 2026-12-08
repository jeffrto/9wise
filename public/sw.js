// Receives files from the Android share sheet and hands them to the page.
const SHARE_CACHE = '9wise-share';
const SHARED = 'shared-file';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.href !== new URL('share', self.registration.scope).href) return;
  event.respondWith(receiveShare(event.request));
});

async function receiveShare(request) {
  const form = await request.formData();
  let files = form.getAll('file').filter((f) => f instanceof File && f.size);
  if (!files.length) {
    const text = form.get('text');
    const title = String(form.get('title') || 'Shared');
    if (typeof text === 'string' && text.trim()) files = [new File([text], `${title}.md`, { type: 'text/markdown' })];
  }
  const cache = await caches.open(SHARE_CACHE);
  for (let i = 0; await cache.delete(`${SHARED}/${i}`); i++);
  for (const [i, file] of files.entries()) {
    await cache.put(`${SHARED}/${i}`, new Response(file, { headers: { 'x-file-name': encodeURIComponent(file.name) } }));
  }
  return Response.redirect(new URL('./?share', self.registration.scope).href, 303);
}
