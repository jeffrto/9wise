import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { takeSharedFiles } from '../src/ui/share.ts';

const SCOPE = 'https://example.github.io/9wise/';

class FakeCaches {
  stores = new Map<string, Map<string, Response>>();
  async open(name: string) {
    let store = this.stores.get(name);
    if (!store) this.stores.set(name, (store = new Map()));
    return {
      put: async (key: string, res: Response) => void store.set(key, res),
      match: async (key: string) => store.get(key)?.clone(),
      delete: async (key: string) => store.delete(key),
    };
  }
}

type FetchEvent = { request: Request; respondWith(r: Promise<Response>): void };

function loadWorker(caches: FakeCaches) {
  const listeners: Record<string, (e: FetchEvent) => void> = {};
  const self = {
    registration: { scope: SCOPE },
    clients: { claim: async () => {} },
    skipWaiting: () => {},
    addEventListener: (type: string, fn: (e: FetchEvent) => void) => (listeners[type] = fn),
  };
  new Function('self', 'caches', readFileSync('public/sw.js', 'utf8'))(self, caches);
  return async (request: Request) => {
    let response: Promise<Response> | undefined;
    listeners.fetch!({ request, respondWith: (r) => (response = r) });
    return response;
  };
}

function share(form: FormData, url = `${SCOPE}share`) {
  return new Request(url, { method: 'POST', body: form });
}

describe('share target', () => {
  it('manifest posts to the path the worker handles', () => {
    const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
    expect(manifest.share_target).toMatchObject({ action: 'share', method: 'POST', enctype: 'multipart/form-data' });
    expect(manifest.share_target.params.files[0].name).toBe('file');
    expect(readFileSync('index.html', 'utf8')).toContain('rel="manifest"');
  });

  it('keeps a shared file and redirects to the app', async () => {
    const caches = new FakeCaches();
    const fetch = loadWorker(caches);
    const form = new FormData();
    form.append('file', new File(['Title: x'], 'Café - Bookmarks.md'));

    const res = (await fetch(share(form)))!;
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`${SCOPE}?share`);

    const [file, ...rest] = await takeSharedFiles(caches as unknown as CacheStorage);
    expect(rest).toEqual([]);
    expect(file?.name).toBe('Café - Bookmarks.md');
    expect(await file?.text()).toBe('Title: x');
    expect(await takeSharedFiles(caches as unknown as CacheStorage)).toEqual([]);
  });

  it('keeps several shared files and drops ones left from an earlier share', async () => {
    const caches = new FakeCaches();
    const fetch = loadWorker(caches);
    const first = new FormData();
    for (const name of ['a.md', 'b.md', 'c.md']) first.append('file', new File([name], name));
    await fetch(share(first));
    const second = new FormData();
    for (const name of ['d.md', 'e.md']) second.append('file', new File([name], name));
    await fetch(share(second));

    const files = await takeSharedFiles(caches as unknown as CacheStorage);
    expect(files.map((f) => f.name)).toEqual(['d.md', 'e.md']);
  });

  it('turns shared text into a file when no file comes', async () => {
    const caches = new FakeCaches();
    const form = new FormData();
    form.append('title', 'Meditations - Bookmarks');
    form.append('text', 'Title: x');
    await loadWorker(caches)(share(form));

    const [file] = await takeSharedFiles(caches as unknown as CacheStorage);
    expect(file?.name).toBe('Meditations - Bookmarks.md');
    expect(await file?.text()).toBe('Title: x');
  });

  it('leaves other requests alone', async () => {
    const fetch = loadWorker(new FakeCaches());
    expect(await fetch(new Request(`${SCOPE}share`))).toBeUndefined();
    expect(await fetch(share(new FormData(), `${SCOPE}other`))).toBeUndefined();
  });
});
