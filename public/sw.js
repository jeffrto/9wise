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
  let file = form.get('file');
  if (!(file instanceof File) || !file.size) {
    const text = form.get('text');
    const title = String(form.get('title') || 'Shared');
    file = typeof text === 'string' && text.trim() ? new File([text], `${title}.md`, { type: 'text/markdown' }) : null;
  }
  const cache = await caches.open(SHARE_CACHE);
  if (file) {
    await cache.put(SHARED, new Response(file, { headers: { 'x-file-name': encodeURIComponent(file.name) } }));
  } else {
    await cache.delete(SHARED);
  }
  return Response.redirect(new URL('./?share', self.registration.scope).href, 303);
}
