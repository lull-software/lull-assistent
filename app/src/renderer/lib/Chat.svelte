<script lang="ts">
	import Composer from './Composer.svelte';
	import { lull } from './state.svelte.ts';
	import TurnView from './TurnView.svelte';

	const status = $derived(lull.status);
	const current = $derived(status?.turn ?? null);
	const midnight = new Date().setHours(0, 0, 0, 0);
	const today = $derived(
		[...lull.history.filter((t) => t.id !== current?.id), ...(current ? [current] : [])]
			.filter((t) => t.startedAt >= midnight)
			.sort((a, b) => a.startedAt - b.startedAt)
	);

	let end = $state<HTMLElement>();
	$effect(() => {
		if (today.length) end?.scrollIntoView({ block: 'end' });
	});
</script>

<main>
	<h2 class="small dim">Today</h2>
	{#if today.length}
		<ol>
			{#each today as turn (turn.id)}
				<li class="card"><TurnView {turn} /></li>
			{/each}
		</ol>
	{:else}
		<div class="empty">
			<p>Nothing yet today.</p>
			<p class="dim">
				Type a question or an idea below, or say it out loud. The answers show up here.
			</p>
		</div>
	{/if}
	<div bind:this={end}>
		<Composer disabled={status?.phase === 'thinking' || status?.turn?.status === 'thinking'} />
	</div>
</main>

<style>
	main {
		display: grid;
		gap: 16px;
		max-width: 720px;
	}

	h2 {
		font-weight: 400;
	}

	ol {
		display: grid;
		gap: 12px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.empty {
		display: grid;
		gap: 4px;
		padding: 8px 0 16px;
	}
</style>
