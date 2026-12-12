<script lang="ts">
	import type { RouteId } from '../../../../src/core/types.ts';
	import { lull } from './state.svelte.ts';

	let { disabled = false }: { disabled?: boolean } = $props();

	let route = $state<RouteId>('ask');
	let text = $state('');

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		const value = text.trim();
		if (!value || disabled) return;
		await lull.say(value, route);
		if (!lull.error) text = '';
	}
</script>

<form onsubmit={submit}>
	<div class="routes" role="group" aria-label="What to send">
		<button
			class="ghost"
			type="button"
			aria-pressed={route === 'ask'}
			onclick={() => (route = 'ask')}>Ask</button
		>
		<button
			class="ghost"
			type="button"
			aria-pressed={route === 'idea'}
			onclick={() => (route = 'idea')}>Idea</button
		>
	</div>
	<div class="row">
		<input
			class="field"
			bind:value={text}
			placeholder={route === 'ask' ? 'Type a question' : 'Type an idea to keep'}
			aria-label={route === 'ask' ? 'Question' : 'Idea'}
			maxlength="8000"
		/>
		<button class="ghost send" type="submit" disabled={disabled || !text.trim()}>
			{route === 'ask' ? 'Ask' : 'Save'}
		</button>
	</div>
</form>

<style>
	form {
		display: grid;
		gap: 8px;
	}

	.routes {
		display: flex;
		gap: 4px;
	}

	.routes .ghost {
		height: 32px;
		padding: 0 12px;
		font-size: 13px;
	}

	.row {
		display: flex;
		gap: 8px;
	}

	.send {
		height: 44px;
		background: var(--lull-elevated);
	}
</style>
