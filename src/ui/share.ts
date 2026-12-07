// Must match public/sw.js.
const SHARE_CACHE = '9wise-share';
const SHARED = 'shared-file';

/** Reads and clears the file the service worker kept from the share sheet. */
export async function takeSharedFile(storage: CacheStorage = caches): Promise<File | null> {
  const cache = await storage.open(SHARE_CACHE);
  const response = await cache.match(SHARED);
  if (!response) return null;
  await cache.delete(SHARED);
  const name = decodeURIComponent(response.headers.get('x-file-name') ?? 'Shared.md');
  return new File([await response.blob()], name);
}

export function registerServiceWorker(): void {
  navigator.serviceWorker?.register('./sw.js').catch(() => {});
}
