<script lang="ts">
	import type { T3Thread } from '../../../../src/core/protocol.ts';
	import { threadState, waitsForYou } from '../../../../src/core/threads.ts';
	import { when } from './format.ts';
	import { lull } from './state.svelte.ts';

	const SHOWN = 5;
	const threads = $derived(lull.threads);
	const waiting = $derived(threads?.filter(waitsForYou) ?? []);
	const lately = $derived(threads?.filter((t) => !waitsForYou(t)) ?? []);

	$effect(() => {
		const read = () => void lull.listThreads();
		read();
		window.addEventListener('focus', read);
		return () => window.removeEventListener('focus', read);
	});
</script>

{#snippet list(items: T3Thread[], id: string, label: string, count: boolean)}
	<section aria-labelledby={id}>
		<h3 {id} class="small dim">{label}</h3>
		<ul>
			{#each items.slice(0, SHOWN) as thread (thread.id)}
				{@const meta = `${thread.project} · ${threadState(thread)} · ${when(thread.updatedAt)}`}
				<li>
					{#if thread.link}
						<button class="row" type="button" onclick={() => lull.openLink(thread.link!)}>
							<span class="title">{thread.title}</span>
							<span class="dim small">{meta}</span>
						</button>
					{:else}
						<div class="row">
							<span class="title">{thread.title}</span>
							<span class="dim small">{meta}</span>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
		{#if count && items.length > SHOWN}
			<p class="dim small more">And {items.length - SHOWN} more in T3 Code.</p>
		{/if}
	</section>
{/snippet}

<div class="threads">
	<h2>T3 Code</h2>
	{#if !threads}
		<p class="dim">{lull.threadsError ?? 'Looking at your threads.'}</p>
	{:else if threads.length === 0}
		<p class="dim">No thread changed this week.</p>
	{:else}
		{#if waiting.length}
			{@render list(waiting, 'waiting', 'Waiting for you', true)}
		{/if}
		{#if lately.length}
			{@render list(lately, 'lately', 'Lately', false)}
		{/if}
	{/if}
</div>

<style>
	.threads {
		display: grid;
		gap: 20px;
		align-content: start;
	}

	h2 {
		font-size: 15px;
		font-weight: 400;
		color: var(--lull-soft);
	}

	section {
		display: grid;
		gap: 6px;
	}

	h3 {
		font-weight: 400;
	}

	ul {
		list-style: none;
		margin: 0 -16px;
		padding: 0;
		display: grid;
		gap: 2px;
	}

	.row {
		display: grid;
		gap: 2px;
		width: 100%;
		padding: 10px 16px;
		border: 0;
		border-radius: var(--lull-radius);
		background: transparent;
		color: inherit;
		font: inherit;
		text-align: left;
	}

	button.row:hover {
		background: var(--lull-surface);
	}

	.title {
		color: var(--lull-silver);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.more {
		padding-top: 2px;
	}
</style>
