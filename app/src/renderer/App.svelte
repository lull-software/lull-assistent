<script lang="ts">
	import { PROVIDER_NAMES } from '../../../src/core/messages.ts';
	import Chat from './lib/Chat.svelte';
	import History from './lib/History.svelte';
	import Logo from './lib/Logo.svelte';
	import Orb, { type OrbState } from './lib/Orb.svelte';
	import Settings from './lib/Settings.svelte';
	import { lull, type Tab, type View } from './lib/state.svelte.ts';
	import Threads from './lib/Threads.svelte';
	import TurnView from './lib/TurnView.svelte';
	import Welcome from './lib/Welcome.svelte';

	const connection = $derived(lull.connection);
	const status = $derived(lull.status);
	const online = $derived(connection.state === 'connected' && status !== null);
	const provider = $derived(status ? PROVIDER_NAMES[status.provider] : 'the provider');
	const current = $derived(status?.turn ?? null);
	const newestFirst = $derived([...lull.history].reverse());
	const busy = $derived(status?.phase === 'capturing' || status?.phase === 'thinking');
	const question = $derived(status?.question ?? null);

	const TABS: { tab: Tab; label: string }[] = [
		{ tab: 'home', label: 'Home' },
		{ tab: 'chat', label: 'Chat' },
		{ tab: 'history', label: 'History' }
	];
	let back = $state<Tab>('home');

	function show(view: View) {
		lull.view = view;
		window.scrollTo(0, 0);
	}

	function toggleSettings() {
		if (lull.view === 'settings') show(back);
		else {
			back = lull.view;
			show('settings');
		}
	}

	const orb = $derived.by((): OrbState => {
		if (!online || !status) return 'offline';
		if (status.muted) return 'muted';
		if (question) return 'followup';
		if (status.phase === 'listening') return status.speaking ? 'speaking' : 'listening';
		return status.phase;
	});

	const headline = $derived.by((): { title: string; sub: string } => {
		if (connection.state === 'starting') {
			return { title: 'Starting', sub: 'Loading the speech models. This takes a few seconds.' };
		}
		if (connection.state === 'offline') {
			return {
				title: 'Lull Sail is not running',
				sub:
					connection.reason ||
					(connection.canStart
						? 'Start it to listen. It keeps running when you close this window.'
						: 'Install it first. The README has the steps.')
			};
		}
		if (!status) return { title: 'Connecting', sub: '' };
		if (question) {
			return {
				title: 'Say yes or no',
				sub: status.muted
					? 'The microphone is closed, so answer below.'
					: `${provider} asks before it changes something.`
			};
		}
		if (status.muted)
			return { title: 'Muted', sub: 'The microphone is closed. You can still type.' };
		switch (status.phase) {
			case 'listening': {
				const hour = new Date().getHours();
				return {
					title: hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening',
					sub: `Sail is listening. Say "Hey ${status.name || 'Sail'}" to ask something, or "I got an idea" to keep one.`
				};
			}
			case 'capturing':
				return {
					title: status.route === 'idea' ? 'Taking down your idea' : 'Go on',
					sub: status.draft?.text ? `"${status.draft.text}"` : ''
				};
			case 'thinking':
				return { title: `Asking ${provider}`, sub: '' };
			case 'followup':
				return {
					title: 'Anything else?',
					sub: `Go on without "Hey ${status.name || 'Sail'}", or say thanks.`
				};
			case 'talking':
				return {
					title: status.route ? 'Reading the answer' : 'Trying the voice',
					sub: 'Say "stop" to cut it short.'
				};
		}
	});
</script>

<div class="app">
	<header>
		<div class="brand">
			<Logo />
			<span class="wordmark">Lull Sail</span>
		</div>
		{#if online}
			<nav aria-label="Pages">
				{#each TABS as { tab, label } (tab)}
					<button
						class="ghost"
						type="button"
						aria-current={lull.view === tab ? 'page' : undefined}
						onclick={() => show(tab)}>{label}</button
					>
				{/each}
			</nav>
			<button
				class="ghost cog"
				type="button"
				title="Settings"
				aria-label="Settings"
				aria-pressed={lull.view === 'settings'}
				onclick={toggleSettings}
			>
				<!-- Lucide's settings icon (ISC License, Copyright (c) Lucide Icons and Contributors), as in Lull Music. -->
				<svg
					width="18"
					height="18"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path
						d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"
					/>
					<circle cx="12" cy="12" r="3" />
				</svg>
			</button>
		{/if}
	</header>

	{#if lull.error}
		<p class="error" role="alert">{lull.error}</p>
	{/if}

	{#if online && lull.view === 'settings'}
		<Settings />
	{:else if online && lull.view === 'chat'}
		<Chat />
	{:else if online && lull.view === 'history'}
		<main>
			<History turns={newestFirst} />
		</main>
	{:else}
		<main class="home">
			<div class="now">
				<section class="state" aria-live="polite">
					<Orb state={orb} />
					<div class="words">
						<h1>{headline.title}</h1>
						{#if headline.sub}
							<p class="sub">{headline.sub}</p>
						{/if}
					</div>
				</section>

				{#if status?.problems.length}
					<section class="problems" aria-labelledby="problems">
						<h2 id="problems" class="small">Needs attention</h2>
						{#each status.problems as problem (problem.code)}
							<p>{problem.message}</p>
						{/each}
					</section>
				{/if}

				<div class="controls">
					{#if online && status}
						<button class="primary" type="button" onclick={lull.toggleMute}>
							{status.muted ? 'Unmute' : 'Mute'}
						</button>
						{#if status.phase === 'talking'}
							<button class="ghost" type="button" onclick={lull.cancel}>Stop</button>
						{:else if busy}
							<button class="ghost" type="button" onclick={lull.cancel}>Cancel</button>
						{/if}
					{:else if connection.state === 'offline' && connection.canStart}
						<button class="primary" type="button" onclick={lull.start}>Start Lull Sail</button>
					{/if}
				</div>

				{#if online && question}
					<section class="question" aria-labelledby="question-title">
						<p class="small dim">{provider} wants to</p>
						<h2 id="question-title">{question.title}</h2>
						{#if question.detail}
							<p class="detail">{question.detail}</p>
						{/if}
						<div class="answers">
							<button class="primary" type="button" onclick={() => lull.answer(true)}>Allow</button>
							<button class="ghost" type="button" onclick={() => lull.answer(false)}>Don't</button>
						</div>
						<p class="small dim">With no answer, Sail says no after a minute.</p>
					</section>
				{/if}

				{#if online}
					<Welcome />
				{/if}

				{#if online && current}
					<div class="card">
						<TurnView turn={current} />
					</div>
				{/if}
			</div>
			{#if online && lull.config?.config.tools.t3}
				<Threads />
			{/if}
		</main>
	{/if}
</div>

<style>
	.app {
		max-width: 784px;
		margin: 0 auto;
		padding: 0 32px 40px;
		display: grid;
		gap: 16px;
	}

	header {
		position: sticky;
		top: 0;
		z-index: 1;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		box-sizing: content-box;
		min-height: 44px;
		padding: 18px 0 12px;
		background: var(--lull-bg);
	}

	nav {
		display: flex;
		gap: 4px;
	}

	nav .ghost[aria-current='page'] {
		background: var(--lull-hover);
		color: var(--lull-silver);
	}

	.cog {
		display: grid;
		place-items: center;
		width: 40px;
		padding: 0;
	}

	.brand {
		display: flex;
		align-items: center;
		gap: 12px;
		color: var(--lull-silver);
	}

	.home {
		display: grid;
		gap: 36px;
	}

	.now {
		display: grid;
		gap: 24px;
	}

	.state {
		display: flex;
		align-items: center;
		gap: 28px;
		min-height: 140px;
	}

	.words {
		display: grid;
		gap: 6px;
	}

	h1 {
		font-size: 32px;
		font-weight: 300;
		line-height: 1.2;
		color: var(--lull-silver);
	}

	.sub {
		color: var(--lull-soft);
		max-width: 44ch;
	}

	.controls {
		display: flex;
		gap: 8px;
		min-height: 44px;
	}

	/* No red: a problem is silver at weight 500. */
	.problems {
		display: grid;
		gap: 6px;
		padding: 14px 16px;
		background: var(--lull-surface);
		color: var(--lull-silver);
		font-weight: 500;
	}

	.problems h2 {
		font-weight: 400;
		color: var(--lull-soft);
	}

	.error {
		padding: 10px 14px;
		background: var(--lull-surface);
		color: var(--lull-silver);
		font-weight: 500;
	}

	.question {
		display: grid;
		gap: 8px;
		padding: 16px 18px;
		border-radius: var(--lull-radius);
		background: var(--lull-elevated);
		box-shadow: inset 2px 0 0 var(--lull-silver);
	}

	.question h2 {
		font-size: 18px;
		font-weight: 500;
		color: var(--lull-silver);
	}

	.detail {
		color: var(--lull-mid);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		max-height: 240px;
		overflow: auto;
	}

	.answers {
		display: flex;
		gap: 8px;
		margin-top: 6px;
	}

	@media (max-width: 820px) {
		.app {
			padding: 0 18px 32px;
			gap: 12px;
		}

		header {
			padding: 12px 0 8px;
		}

		.state {
			flex-direction: column;
			align-items: flex-start;
			gap: 20px;
			min-height: 0;
		}

		h1 {
			font-size: 28px;
		}
	}

	/* Room for the three tabs and the gear on a phone. */
	@media (max-width: 520px) {
		.wordmark {
			display: none;
		}

		nav .ghost {
			padding: 0 12px;
		}
	}
</style>
