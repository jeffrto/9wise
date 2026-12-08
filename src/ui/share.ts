// Must match public/sw.js.
const SHARE_CACHE = '9wise-share';
const SHARED = 'shared-file';

/** Reads and clears the files the service worker kept from the share sheet. */
export async function takeSharedFiles(storage: CacheStorage = caches): Promise<File[]> {
  const cache = await storage.open(SHARE_CACHE);
  const files: File[] = [];
  for (let i = 0; ; i++) {
    const response = await cache.match(`${SHARED}/${i}`);
    if (!response) break;
    await cache.delete(`${SHARED}/${i}`);
    const name = decodeURIComponent(response.headers.get('x-file-name') ?? 'Shared.md');
    files.push(new File([await response.blob()], name));
  }
  return files;
}

export function registerServiceWorker(): void {
  navigator.serviceWorker?.register('./sw.js').catch(() => {});
}
