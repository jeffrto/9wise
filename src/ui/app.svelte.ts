import { matchBooks } from '../core/books.ts';
import { SvelteSet } from 'svelte/reactivity';
import { clean } from '../core/clean.ts';
import { applyCompletions, findCompletions, indexBook, type BookIndex } from '../core/complete.ts';
import { diff } from '../core/diff.ts';
import { EpubError, readEpub } from '../core/epub.ts';
import { findBook, findByIsbn, normalizeIsbn, type BookSuggestion } from '../core/lookup.ts';
import { parseExport } from '../core/parser.ts';
import { ReadwiseClient, ReadwiseError, type BookInfo, type ReadwiseBook } from '../core/readwise.ts';
import { planSync, runSync, type SyncOutcome, type SyncProgress } from '../core/sync.ts';
import type { ExistingHighlight, ParseResult } from '../core/types.ts';
import { takeSharedFiles } from './share.ts';
import {
  addToHistory,
  clearHistory,
  forgetBooks,
  getHistory,
  getRememberedBook,
  getToken,
  rememberBook,
  setToken,
} from './storage.ts';

export type Screen =
  | 'connect'
  | 'upload'
  | 'book'
  | 'bookNew'
  | 'preview'
  | 'details'
  | 'completions'
  | 'syncing'
  | 'done'
  | 'offline'
  | 'checkFailed';

export type Chosen =
  | { kind: 'existing'; book: ReadwiseBook }
  | { kind: 'new'; title: string; author: string; imageUrl: string | null };

export const REPO_URL = 'https://github.com/jeffrto/9wise';

function isOffline(err: unknown): boolean {
  return err instanceof TypeError || (typeof navigator !== 'undefined' && !navigator.onLine);
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

class App {
  screen = $state<Screen>(getToken() ? 'upload' : 'connect');
  token = $state<string | null>(getToken());
  busy = $state(false);
  error = $state<string | null>(null);
  tokenError = $state<string | null>(null);
  /** Files picked in the last batch that aren't ElevenReader exports. */
  rejected = $state.raw<string[]>([]);

  /** Files shared from Android before a token was saved. */
  pending = $state.raw<File[]>([]);
  /** Files waiting after the current one, and the size of the batch. */
  queue = $state.raw<{ name: string; parsed: ParseResult }[]>([]);
  batch = $state(0);
  history = $state.raw(getHistory());
  fileName = $state('');
  parsed = $state.raw<ParseResult | null>(null);
  merge = $state(true);
  cleaned = $derived(this.parsed ? clean(this.parsed, { merge: this.merge }) : null);

  epub = $state.raw<{ name: string; index: BookIndex } | null>(null);
  epubState = $state<'idle' | 'reading' | { error: string }>('idle');
  /** Highlights whose completion the user turned off. */
  skipped = new SvelteSet<number>();
  completion = $derived(this.epub && this.cleaned ? findCompletions(this.cleaned.highlights, this.epub.index) : null);
  highlights = $derived.by(() => {
    const highlights = this.cleaned?.highlights ?? [];
    if (!this.completion) return highlights;
    return applyCompletions(
      highlights,
      this.completion.completions.filter((c) => !this.skipped.has(c.highlight)),
    );
  });

  library = $state.raw<ReadwiseBook[] | null>(null);
  candidates = $state.raw<ReadwiseBook[]>([]);
  rememberedId = $state<number | null>(null);
  selected = $state<number | 'new'>('new');
  draft = $state({ title: '', author: '', cover: '' });
  brokenCover = $state<string | null>(null);
  /** Pasted cover link: null when empty, 'invalid' when it isn't an https URL. */
  coverLink = $derived.by(() => {
    const value = this.draft.cover.trim();
    if (!value) return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' ? url.href : 'invalid';
    } catch {
      return 'invalid';
    }
  });
  newCover = $derived.by(() => {
    if (this.coverLink === 'invalid') return null;
    if (this.coverLink) return this.coverLink;
    const picked = this.suggestion === 'none' ? null : this.suggestions?.[this.suggestion];
    return picked?.coverUrl ?? null;
  });
  canConfirmNewBook = $derived(
    !!this.draft.title.trim() &&
      this.coverLink !== 'invalid' &&
      !(this.coverLink && this.brokenCover === this.coverLink),
  );
  suggestions = $state.raw<BookSuggestion[] | null>(null);
  suggestion = $state<number | 'none'>('none');
  isbn = $state<'idle' | 'searching' | 'invalid' | 'notFound'>('idle');

  chosen = $state.raw<Chosen | null>(null);
  existing = $state.raw<ExistingHighlight[] | null>(null);
  deleteContained = $state(false);
  diff = $derived(this.cleaned && this.existing ? diff(this.highlights, this.existing) : null);
  book = $derived<BookInfo | null>(
    !this.chosen
      ? null
      : this.chosen.kind === 'existing'
        ? { title: this.chosen.book.title, author: this.chosen.book.author }
        : {
            title: this.chosen.title.trim(),
            author: this.chosen.author.trim() || null,
            imageUrl: this.chosen.imageUrl,
          },
  );
  plan = $derived(
    this.diff && this.book ? planSync(this.diff, this.book, { deleteContained: this.deleteContained }) : null,
  );

  progress = $state<SyncProgress | null>(null);
  waitUntil = $state<number | null>(null);
  outcome = $state.raw<SyncOutcome | null>(null);
  private retry: (() => Promise<void>) | null = null;
  private lookedUp: ParseResult | null = null;

  private client(): ReadwiseClient {
    return new ReadwiseClient({
      token: this.token ?? '',
      onRateLimit: (ms) => (this.waitUntil = Date.now() + ms),
    });
  }

  private async run(action: () => Promise<void>, retry: () => Promise<void> = () => this.run(action)) {
    this.busy = true;
    this.error = null;
    try {
      await action();
    } catch (err) {
      if (err instanceof ReadwiseError && (err.status === 401 || err.status === 403)) {
        this.forgetToken();
        this.tokenError = 'Readwise no longer accepts your saved token. Paste it again.';
      } else if (isOffline(err)) {
        this.retry = retry;
        this.screen = 'offline';
      } else {
        this.error = message(err);
      }
    } finally {
      this.busy = false;
    }
  }

  async connect(input: string) {
    const token = input.trim();
    this.tokenError = null;
    if (!token) {
      this.tokenError = 'Paste your token first.';
      return;
    }
    this.busy = true;
    try {
      const ok = await new ReadwiseClient({ token }).checkToken();
      if (!ok) {
        this.tokenError =
          "Readwise didn't accept this token. Copy it again, making sure nothing is cut off. Nothing was saved.";
        return;
      }
      setToken(token);
      this.token = token;
      this.screen = 'upload';
      const pending = this.pending;
      this.pending = [];
      if (pending.length) void this.loadFiles(pending);
    } catch (err) {
      this.tokenError = isOffline(err)
        ? "Can't reach Readwise. Check your connection and try again."
        : `Readwise had a problem checking the token (${message(err)}). Try again in a moment.`;
    } finally {
      this.busy = false;
    }
  }

  forgetToken() {
    setToken(null);
    this.token = null;
    this.pending = [];
    this.tokenError = null;
    this.library = null;
    this.reset();
    this.screen = 'connect';
  }

  /** "Forget token" button: also wipes what this browser knows about the user's books. */
  signOut() {
    forgetBooks();
    this.clearHistory();
    this.forgetToken();
  }

  reset() {
    this.queue = [];
    this.batch = 0;
    this.rejected = [];
    this.clearFile();
    this.screen = this.token ? 'upload' : 'connect';
  }

  private clearFile() {
    this.parsed = null;
    this.fileName = '';
    this.merge = true;
    this.removeEpub();
    this.chosen = null;
    this.existing = null;
    this.deleteContained = false;
    this.outcome = null;
    this.progress = null;
    this.error = null;
    this.suggestions = null;
    this.suggestion = 'none';
    this.isbn = 'idle';
  }

  async openShared(take: () => Promise<File[]> = takeSharedFiles) {
    const files = await take().catch(() => []);
    if (!files.length) return;
    if (this.token) await this.loadFiles(files);
    else this.pending = files;
  }

  async loadFiles(files: File[]) {
    const loaded: { name: string; parsed: ParseResult }[] = [];
    const rejected: string[] = [];
    for (const file of files) {
      const parsed = parseExport(await file.text(), file.name);
      if (parsed.blocks.length) loaded.push({ name: file.name, parsed });
      else rejected.push(file.name);
    }
    if (!loaded.length) {
      this.rejected = rejected;
      return;
    }
    this.reset();
    this.rejected = rejected;
    this.batch = loaded.length;
    this.queue = loaded;
    await this.next();
  }

  /** Position of the current file in the batch, from 1. */
  get position(): number {
    return this.batch - this.queue.length;
  }

  /** Moves to the next file of the batch, or back to upload when none is left. */
  async next() {
    const [file, ...rest] = this.queue;
    if (!file) return this.reset();
    this.clearFile();
    this.queue = rest;
    this.fileName = file.name;
    this.parsed = file.parsed;
    this.screen = 'book';
    await this.loadLibrary();
  }

  clearHistory() {
    clearHistory();
    this.history = [];
  }

  async loadLibrary() {
    await this.run(async () => {
      this.screen = 'book';
      this.library ??= await this.client().listBooks();
      const title = this.parsed!.bookTitle;
      const remembered = getRememberedBook(title);
      const known = remembered && this.library.find((b) => b.id === remembered.bookId);
      const matches = matchBooks(title, this.library).filter((b) => b !== known);
      this.candidates = known ? [known, ...matches.slice(0, 2)] : matches;
      this.rememberedId = known ? known.id : null;
      this.draft = { title, author: '', cover: '' };
      this.brokenCover = null;
      if (this.candidates[0]) {
        this.selected = this.candidates[0].id;
      } else {
        this.selected = 'new';
        this.openBookNew();
      }
    });
  }

  openBookNew() {
    this.screen = 'bookNew';
    const parsed = this.parsed;
    if (!parsed || this.lookedUp === parsed) return;
    this.lookedUp = parsed;
    void findBook(this.draft.title || parsed.bookTitle).then((found) => {
      if (this.parsed !== parsed) return;
      this.suggestions = found;
      if (found[0] && !this.draft.author.trim()) this.pickSuggestion(0);
    });
  }

  async searchIsbn(input: string) {
    const isbn = normalizeIsbn(input);
    if (!isbn) {
      this.isbn = 'invalid';
      return;
    }
    const parsed = this.parsed;
    this.isbn = 'searching';
    const found = await findByIsbn(isbn);
    if (this.parsed !== parsed) return;
    if (!found) {
      this.isbn = 'notFound';
      return;
    }
    this.isbn = 'idle';
    this.suggestions = [found, ...(this.suggestions ?? [])].slice(0, 4);
    this.pickSuggestion(0);
  }

  pickSuggestion(choice: number | 'none') {
    this.suggestion = choice;
    const picked = choice === 'none' ? null : this.suggestions?.[choice];
    this.draft.author = picked ? picked.author : '';
  }

  async chooseBook() {
    if (this.selected === 'new') {
      this.openBookNew();
      return;
    }
    const book = this.candidates.find((b) => b.id === this.selected);
    if (!book) return;
    this.chosen = { kind: 'existing', book };
    this.deleteContained = false;
    await this.loadExisting();
  }

  confirmNewBook() {
    if (!this.canConfirmNewBook) return;
    this.chosen = {
      kind: 'new',
      title: this.draft.title,
      author: this.draft.author,
      imageUrl: this.newCover,
    };
    this.existing = [];
    this.showPreview();
  }

  async loadExisting() {
    const chosen = this.chosen;
    if (chosen?.kind !== 'existing') return this.showPreview();
    await this.run(async () => {
      this.existing = await this.client().exportBookHighlights(chosen.book.id);
      this.showPreview();
    });
  }

  showPreview() {
    this.screen = this.cleaned?.check.ok ? 'preview' : 'checkFailed';
  }

  async loadEpub(file: File) {
    this.epubState = 'reading';
    const parsed = this.parsed;
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      // Let the "Reading" state paint before the synchronous unzip.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const index = indexBook(readEpub(data));
      if (this.parsed !== parsed) return;
      this.skipped.clear();
      this.epub = { name: file.name, index };
      this.epubState = 'idle';
    } catch (err) {
      this.epubState = { error: err instanceof EpubError ? err.message : "This file couldn't be read as an EPUB." };
    }
  }

  removeEpub() {
    this.epub = null;
    this.epubState = 'idle';
    this.skipped.clear();
  }

  toggleCompletion(id: number) {
    if (this.skipped.has(id)) this.skipped.delete(id);
    else this.skipped.add(id);
  }

  setMerge(merge: boolean) {
    this.merge = merge;
    this.skipped.clear();
    if (this.screen === 'checkFailed' || !this.cleaned?.check.ok) this.showPreview();
  }

  async tryAgain() {
    const retry = this.retry;
    this.retry = null;
    if (retry) await retry();
  }

  async sync() {
    const plan = this.plan;
    if (!plan || !this.cleaned?.check.ok) return;
    this.screen = 'syncing';
    this.progress = null;
    this.waitUntil = null;
    await this.run(
      async () => {
        try {
          this.outcome = await runSync(this.client(), plan, (p) => {
            this.progress = p;
            this.waitUntil = null;
          });
        } catch (err) {
          this.screen = 'preview';
          throw err;
        }
        const bookId = this.outcome.book?.id ?? (this.chosen?.kind === 'existing' ? this.chosen.book.id : null);
        if (bookId && this.book) {
          rememberBook(this.parsed!.bookTitle, {
            bookId,
            title: this.book.title,
            author: this.book.author ?? null,
          });
        }
        this.history = addToHistory({
          date: new Date().toISOString(),
          title: this.book!.title,
          fileName: this.fileName,
          added: this.outcome.created,
          extended: this.outcome.extended,
          notes: this.outcome.notes,
          deleted: this.outcome.deleted,
          url: this.readwiseUrl,
        });
        this.library = null;
        this.screen = 'done';
      },
      () => this.loadExisting(),
    );
    // A failed sync may have sent part of the changes: compare again before the next attempt.
    if ((this.screen as Screen) === 'preview' && this.chosen?.kind === 'existing') {
      const error = this.error;
      await this.loadExisting();
      this.error = error && `Sync stopped: ${error}. The preview below is up to date with Readwise.`;
    }
  }

  get readwiseUrl(): string {
    return (
      this.outcome?.book?.highlights_url ??
      (this.chosen?.kind === 'existing' ? this.chosen.book.highlights_url : null) ??
      'https://readwise.io/books'
    );
  }
}

export const app = new App();
