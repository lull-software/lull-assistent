<script lang="ts">
	import { lull } from './state.svelte.ts';

	const welcome = $derived(lull.config?.config.welcome ?? null);
	const unset = $derived(welcome !== null && welcome.enabled && !welcome.items.length);
	const status = $derived(lull.status);
	// Only Claude has the tool that saves the list. Another provider gets the words as they are.
	const claude = $derived(status?.provider === 'claude');
	const busy = $derived(status?.phase === 'thinking');

	/** The setup was on this screen, so its result is shown here too. */
	let started = $state(false);
	let asked = $state(false);
	let text = $state('');

	$effect(() => {
		if (unset) started = true;
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		const value = text.trim();
		if (!value || busy) return;
		if (!claude) await lull.configure({ welcome: { items: [value] } });
		else if (asked) await lull.say(value, 'ask');
		else await lull.say(`Set up my welcome. When my computer starts, tell me: ${value}`, 'ask');
		if (lull.error) return;
		text = '';
		asked = true;
	}

	async function talk() {
		await lull.say('Help me set up my welcome.', 'ask', true);
		if (!lull.error) asked = true;
	}
</script>

{#if unset}
	<section class="card" aria-labelledby="welcome-title">
		<div class="words">
			<h2 id="welcome-title">What should Sail tell you when your computer starts?</h2>
			<p>
				The weather, the emails that need an answer, the tasks in a file. Anything Sail can look up.
			</p>
		</div>
		<form onsubmit={submit}>
			<input
				class="field"
				bind:value={text}
				placeholder={asked
					? 'Answer Sail, or add something'
					: 'The weather in Antwerp, and the tasks in my todo file'}
				aria-label="What Sail tells you"
				maxlength={claude ? 2000 : 300}
			/>
			<button class="ghost filled" type="submit" disabled={busy || !text.trim()}>
				{asked ? 'Send' : 'Set it up'}
			</button>
		</form>
		<div class="other">
			{#if claude}
				<button class="ghost filled" type="button" disabled={busy || status?.muted} onclick={talk}>
					Talk about it
				</button>
			{/if}
			<button
				class="ghost"
				type="button"
				onclick={() => lull.configure({ welcome: { enabled: false } })}>Not now</button
			>
		</div>
		{#if claude}
			<p class="small dim">
				{status?.muted
					? 'Unmute the microphone to talk about it.'
					: 'Sail asks you out loud, and you answer without "Hey Sail".'}
			</p>
		{/if}
	</section>
{:else if started && welcome?.items.length}
	<section class="card" aria-labelledby="welcome-title">
		<h2 id="welcome-title">When your computer starts, Sail tells you</h2>
		<ul>
			{#each welcome.items as item, i (i)}
				<li>{item}</li>
			{/each}
		</ul>
		<div class="other">
			<button class="ghost filled" type="button" disabled={busy} onclick={lull.welcome}
				>Say it now</button
			>
			<button class="ghost" type="button" onclick={() => (started = false)}>Done</button>
		</div>
		<p class="small dim">Change it in Settings, or tell Sail what to add.</p>
	</section>
{/if}

<style>
	section,
	.words {
		display: grid;
		gap: 16px;
	}

	.words {
		gap: 6px;
	}

	h2 {
		font-size: 19px;
		font-weight: 300;
		line-height: 1.4;
		color: var(--lull-silver);
		/* Keeps clear of the card's cut corner. */
		padding-right: 12px;
	}

	form {
		display: flex;
		gap: 8px;
	}

	.filled {
		height: 44px;
		background: var(--lull-elevated);
	}

	.other {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	ul {
		display: grid;
		gap: 6px;
		margin: 0;
		padding: 0;
		list-style: none;
		color: var(--lull-silver);
	}

	li {
		padding-left: 18px;
		position: relative;
		overflow-wrap: anywhere;
	}

	li::before {
		content: '';
		position: absolute;
		left: 2px;
		top: 0.75em;
		width: 6px;
		height: 1px;
		background: var(--lull-soft);
	}

	@media (max-width: 520px) {
		form {
			flex-direction: column;
		}
	}
</style>
