<script lang="ts">
	import { failureReason, noteTitle } from '../../../../src/core/messages.ts';
	import { isWelcomeRequest } from '../../../../src/core/prompts.ts';
	import type { Turn, TurnRecord } from '../../../../src/core/types.ts';
	import { blocks, when } from './format.ts';
	import { lull } from './state.svelte.ts';

	let { turn, compact = false }: { turn: Turn | TurnRecord; compact?: boolean } = $props();

	const said = $derived(turn.request ?? turn.heard);
	const note = $derived('note' in turn ? turn.note : null);
	const isIdea = $derived(turn.route === 'idea');
	const isWelcome = $derived(isWelcomeRequest(said));
	const body = $derived(blocks(turn.reply));

	let copied = $state<number | null>(null);
	async function copy(text: string, i: number) {
		await navigator.clipboard.writeText(text);
		copied = i;
		setTimeout(() => copied === i && (copied = null), 2000);
	}
</script>

<article class:compact>
	<p class="meta small">
		<span>
			{isIdea ? 'Your idea' : isWelcome ? 'Your welcome' : turn.typed ? 'You typed' : 'You asked'}
		</span>
		<span class="dim">{when(turn.startedAt)}</span>
	</p>
	{#if !isWelcome}
		<p class="said">{said}</p>
	{/if}

	{#if turn.status === 'transcribing' || (turn.status === 'thinking' && !turn.reply)}
		<p class="waiting dim">Waiting for the answer</p>
	{:else if turn.status === 'failed'}
		<p class="warning">{failureReason(turn)}</p>
		{#if note}
			<p class="dim small">Your words are saved in the note.</p>
		{/if}
	{:else if turn.status === 'cancelled'}
		<p class="dim">Cancelled.</p>
	{:else if compact}
		<p class="reply clamp">
			{isIdea ? (noteTitle(turn.reply) ?? turn.reply) : turn.reply.replace(/^\s*```.*$/gm, '')}
		</p>
	{:else}
		<div class="reply">
			{#each body as block, i (i)}
				{#if block.kind === 'title'}
					<h3>{block.text}</h3>
				{:else if block.kind === 'item'}
					<p class="item">{block.text}</p>
				{:else if block.kind === 'draft'}
					<div class="draft">
						<pre>{block.text}</pre>
						<button class="ghost" type="button" onclick={() => copy(block.text, i)}>
							{copied === i ? 'Copied' : 'Copy'}
						</button>
					</div>
				{:else}
					<p>{block.text}</p>
				{/if}
			{/each}
		</div>
	{/if}

	{#if note && !compact}
		<div class="actions">
			<span class="dim small">Saved to your ideas</span>
			<button class="ghost" type="button" onclick={() => lull.open(note)}>Open note</button>
		</div>
	{/if}
</article>

<style>
	article {
		display: grid;
		gap: 10px;
	}

	.compact {
		gap: 4px;
	}

	.meta {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		color: var(--lull-soft);
	}

	.said {
		color: var(--lull-mid);
	}

	.compact .said {
		color: var(--lull-soft);
	}

	.reply {
		display: grid;
		gap: 8px;
		color: var(--lull-silver);
	}

	.reply h3 {
		font-size: 19px;
		font-weight: 300;
		line-height: 1.4;
	}

	.item {
		position: relative;
		padding-left: 18px;
	}

	.item::before {
		content: '';
		position: absolute;
		left: 2px;
		top: 0.75em;
		width: 6px;
		height: 1px;
		background: var(--lull-soft);
	}

	.draft {
		display: grid;
		gap: 4px;
		padding: 14px 16px 6px;
		border-radius: var(--lull-radius);
		background: var(--lull-elevated);
	}

	.draft pre {
		margin: 0;
		font: inherit;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	.draft button {
		justify-self: end;
		margin-right: -10px;
	}

	.clamp {
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
	}

	/* No red: a problem is brighter silver at weight 500. */
	.warning {
		color: var(--lull-silver);
		font-weight: 500;
	}

	.waiting::after {
		content: '';
		display: inline-block;
		width: 1.2em;
		text-align: left;
		animation: dots 1.4s steps(4, end) infinite;
	}

	@keyframes dots {
		0% {
			content: '';
		}
		25% {
			content: '.';
		}
		50% {
			content: '..';
		}
		75% {
			content: '...';
		}
	}

	.actions {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-top: 4px;
	}
</style>
