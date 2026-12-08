<script lang="ts">
  import { app } from '../app.svelte.ts';
  import { plural } from '../format.ts';
  import Icon from '../Icon.svelte';
  import type { SyncRecord } from '../storage.ts';

  const SHOWN = 5;
  let all = $state(false);
  const list = $derived(all ? app.history : app.history.slice(0, SHOWN));

  const date = (iso: string) =>
    new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  function summary(r: SyncRecord): string {
    const parts = [
      r.added && `${plural(r.added, 'highlight')} added`,
      r.extended && `${r.extended} extended`,
      r.notes && plural(r.notes, 'note') + ' updated',
      r.deleted && `${r.deleted} deleted`,
    ].filter(Boolean);
    return parts.join(' · ') || 'Updated';
  }
</script>

{#if app.history.length}
  <section class="card history" aria-label="Recent syncs">
    <div class="head">
      <h2>Recent syncs</h2>
      <button class="linkish" type="button" onclick={() => app.clearHistory()}>Clear</button>
    </div>
    <ul>
      {#each list as r (r.date + r.fileName)}
        <li>
          <div class="meta">
            <div class="book">{r.title}</div>
            <div class="small">{date(r.date)} · {summary(r)}</div>
          </div>
          {#if r.url}
            <a href={r.url} target="_blank" rel="noopener" aria-label="Open {r.title} in Readwise">
              <Icon name="external" size={16} color="var(--muted)" />
            </a>
          {/if}
        </li>
      {/each}
    </ul>
    {#if app.history.length > SHOWN}
      <button class="linkish" type="button" style="align-self: center" onclick={() => (all = !all)}>
        {all ? 'Show fewer' : `Show all ${app.history.length}`}
      </button>
    {/if}
    <p class="small">Kept only in this browser.</p>
  </section>
{/if}

<style>
  .history {
    padding: 14px 18px;
    gap: 8px;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
  }
  h2 {
    font-size: 15px;
    font-weight: 600;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 0;
    border-bottom: 1px solid var(--line-2);
  }
  li:last-child {
    border-bottom: none;
  }
  .meta {
    flex: 1;
    min-width: 0;
  }
  .book {
    font-size: 15px;
    font-weight: 600;
    overflow-wrap: anywhere;
  }
  a {
    display: flex;
    padding: 6px;
  }
</style>
