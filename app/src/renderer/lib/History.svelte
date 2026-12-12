<script lang="ts">
	import type { TurnRecord } from '../../../../src/core/types.ts';
	import { clip } from '../../../../src/core/messages.ts';
	import TurnView from './TurnView.svelte';

	let { turns }: { turns: TurnRecord[] } = $props();

	let open = $state<string | null>(null);
</script>

<section aria-labelledby="earlier">
	<h2 id="earlier">Earlier</h2>
	{#if turns.length === 0}
		<div class="empty">
			<p>Nothing yet.</p>
			<p class="dim">Questions and ideas you send show up here. Background talk never does.</p>
		</div>
	{:else}
		<ul>
			{#each turns as turn (turn.id)}
				<li class="item" class:open={open === turn.id}>
					{#if open === turn.id}
						<TurnView {turn} />
						<button
							class="ghost less"
							type="button"
							aria-expanded="true"
							onclick={() => (open = null)}
						>
							Show less
						</button>
					{:else}
						<TurnView {turn} compact />
						<!-- Covers the whole row, so the row is one big target without a block inside a button. -->
						<button
							class="expand"
							type="button"
							aria-expanded="false"
							aria-label={`Show all of: ${clip(turn.request ?? turn.heard, 80)}`}
							onclick={() => (open = turn.id)}
						></button>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>

<style>
	section {
		display: grid;
		gap: 16px;
		align-content: start;
	}

	h2 {
		font-size: 15px;
		font-weight: 400;
		color: var(--lull-soft);
	}

	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 2px;
	}

	.item {
		position: relative;
		padding: 14px 16px;
		border-radius: var(--lull-radius);
	}

	.item:hover,
	.open {
		background: var(--lull-surface);
	}

	.expand {
		position: absolute;
		inset: 0;
		width: 100%;
		border: 0;
		border-radius: var(--lull-radius);
		background: transparent;
	}

	.open {
		display: grid;
		gap: 8px;
	}

	.less {
		justify-self: start;
		margin-left: -16px;
	}

	.empty {
		display: grid;
		gap: 4px;
		padding: 16px 0;
		color: var(--lull-mid);
	}
</style>
