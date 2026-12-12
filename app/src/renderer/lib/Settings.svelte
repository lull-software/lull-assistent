<script lang="ts">
	import { DEFAULT_CONFIG, hearsDutch, type SpeechConfig } from '../../../../src/core/config.ts';
	import { PROVIDER_NAMES } from '../../../../src/core/messages.ts';
	import { PROVIDERS, type ProviderId } from '../../../../src/core/types.ts';
	import { lull } from './state.svelte.ts';

	const PLANS: Record<ProviderId, string> = {
		claude: 'Your Claude plan, through Claude Code.',
		codex: 'Your ChatGPT plan, through Codex.',
		antigravity: 'Your Google AI plan, through Antigravity.'
	};

	const config = $derived(lull.config?.config ?? null);
	const status = $derived(lull.status);

	let wake = $state('');
	let ideas = $state('');
	$effect(() => {
		if (!config) return;
		wake = config.wakeWords.join(', ');
		ideas = config.ideasDir;
	});

	function saveWake() {
		const words = wake
			.split(',')
			.map((w) => w.trim())
			.filter(Boolean);
		if (words.length && words.join(',') !== config?.wakeWords.join(',')) {
			void lull.configure({ wakeWords: words });
		}
	}

	function saveIdeas() {
		const dir = ideas.trim();
		if (dir && dir !== config?.ideasDir) void lull.configure({ ideasDir: dir });
	}

	let confirmClear = $state(false);

	async function clearHistory() {
		await lull.clearHistory();
		confirmClear = false;
	}

	const servers = $derived(Object.entries(config?.tools.servers ?? {}));

	function setServer(name: string, enabled: boolean) {
		if (!config) return;
		const all = config.tools.servers;
		void lull.configure({ tools: { servers: { ...all, [name]: { ...all[name], enabled } } } });
	}

	const LANGUAGES: { id: string; name: string; about: string; listen: SpeechConfig }[] = [
		{
			id: 'en',
			name: 'English',
			about: 'Moonshine tiny. About 100 MB of memory.',
			listen: DEFAULT_CONFIG.listen
		},
		{
			id: 'nl',
			name: 'English and Dutch',
			about:
				'Parakeet, a 464 MB download. About 1 GB of memory and nine times the processor time per sentence.',
			listen: { engine: 'parakeet-v3', threads: 1 }
		}
	];
	const language = $derived(config && hearsDutch(config.listen) ? 'nl' : 'en');
	const download = $derived(status?.download ?? null);
	const downloadFailed = $derived(status?.problems.some((p) => p.code === 'download') ?? false);
	const mb = (bytes: number) => Math.round(bytes / 2 ** 20);

	const followUp = $derived((config?.timing.followUpMs ?? 0) > 0);
	const keepHistory = $derived((config?.historySize ?? 0) > 0);
</script>

{#if config}
	<div class="settings">
		<h1>Settings</h1>

		<section aria-labelledby="provider">
			<h2 id="provider">Answers come from</h2>
			<div class="options" role="radiogroup" aria-labelledby="provider">
				{#each PROVIDERS as id (id)}
					<button
						type="button"
						class="option"
						role="radio"
						aria-checked={config.provider === id}
						onclick={() => lull.configure({ provider: id })}
					>
						<span class="name">{PROVIDER_NAMES[id]}</span>
						<span class="dim small">{PLANS[id]}</span>
					</button>
				{/each}
			</div>
			<p class="dim small">
				Lull starts the app you are signed in to. It never sees your password or a key.
			</p>
		</section>

		<section aria-labelledby="tools">
			<h2 id="tools">Tools</h2>
			<label class="check">
				<input
					type="checkbox"
					checked={config.tools.t3}
					onchange={(e) => lull.configure({ tools: { t3: e.currentTarget.checked } })}
				/>
				<span>
					T3 Code
					<span class="dim small block">
						Sees your T3 Code projects and threads. Starting a thread or sending a message asks you
						first.
					</span>
				</span>
			</label>
			{#each servers as [name, server] (name)}
				<label class="check">
					<input
						type="checkbox"
						checked={server.enabled}
						onchange={(e) => setServer(name, e.currentTarget.checked)}
					/>
					<span>
						{name}
						<span class="dim small block">
							{server.allow.length
								? `${server.allow.join(', ')} run without asking. Other tools ask you first.`
								: 'Every tool asks you first.'}
						</span>
					</span>
				</label>
			{/each}
			<p class="dim small">
				{config.provider === 'claude' ? 'Claude' : 'Only Claude'} can use these tools when it answers.
				Add an MCP server under "tools" in <span class="path">{lull.config?.path}</span>.
			</p>
		</section>

		<section aria-labelledby="language">
			<h2 id="language">Language</h2>
			<div class="options" role="radiogroup" aria-labelledby="language">
				{#each LANGUAGES as choice (choice.id)}
					<button
						type="button"
						class="option"
						role="radio"
						aria-checked={language === choice.id}
						onclick={() => lull.configure({ listen: choice.listen })}
					>
						<span class="name">{choice.name}</span>
						<span class="dim small">{choice.about}</span>
					</button>
				{/each}
			</div>
			{#if download}
				<div class="download" role="status">
					<progress max={download.total || undefined} value={download.done}></progress>
					<p class="small">
						{download.total && download.done >= download.total
							? 'Unpacking the speech model for Dutch.'
							: `Downloading the speech model for Dutch, ${mb(download.done)}${download.total ? ` of ${mb(download.total)}` : ''} MB.`}
						Until it is done, Lull listens in English.
					</p>
				</div>
			{:else if downloadFailed}
				<p class="small" role="status">
					Lull could not set up the speech model for Dutch, so it listens in English. Choose English
					and Dutch again to try once more.
				</p>
			{:else}
				<p class="dim small">Lull answers in the language you speak.</p>
			{/if}
		</section>

		<section aria-labelledby="listening">
			<h2 id="listening">Listening</h2>
			<label class="text">
				<span>Name to call it</span>
				<input
					class="field"
					bind:value={wake}
					onchange={saveWake}
					aria-describedby="wake-help"
					spellcheck="false"
				/>
				<span id="wake-help" class="dim small">
					Separate names with commas. A name can be more than one word, like "mister AI".{config.wakeWords.includes(
						'lull'
					)
						? ` "Lull" also counts when the speech model writes "lol" or "lul"${language === 'nl' ? ' after a greeting' : ''}.`
						: ''}
				</span>
			</label>
			<label class="check">
				<input
					type="checkbox"
					checked={followUp}
					onchange={(e) =>
						lull.configure({
							timing: {
								followUpMs: e.currentTarget.checked ? DEFAULT_CONFIG.timing.followUpMs : 0
							}
						})}
				/>
				<span>
					Go on without the name after an answer
					<span class="dim small block"
						>For a few seconds, "and what about..." needs no "Hey {status?.name || 'Lull'}".</span
					>
				</span>
			</label>
			<label class="check">
				<input
					type="checkbox"
					checked={config.startMuted}
					onchange={(e) => lull.configure({ startMuted: e.currentTarget.checked })}
				/>
				<span>Start muted</span>
			</label>
		</section>

		<section aria-labelledby="feedback">
			<h2 id="feedback">Feedback</h2>
			<label class="check">
				<input
					type="checkbox"
					checked={config.sounds}
					onchange={(e) => lull.configure({ sounds: e.currentTarget.checked })}
				/>
				<span>Chimes when Lull listens and answers</span>
			</label>
			<label class="check">
				<input
					type="checkbox"
					checked={config.notifications}
					onchange={(e) => lull.configure({ notifications: e.currentTarget.checked })}
				/>
				<span>Show answers as notifications</span>
			</label>
		</section>

		<section aria-labelledby="ideas">
			<h2 id="ideas">Ideas</h2>
			<label class="text">
				<span>Folder for idea notes</span>
				<input class="field" bind:value={ideas} onchange={saveIdeas} spellcheck="false" />
			</label>
		</section>

		<section aria-labelledby="history">
			<h2 id="history">History</h2>
			<label class="check">
				<input
					type="checkbox"
					checked={keepHistory}
					onchange={(e) =>
						lull.configure({
							historySize: e.currentTarget.checked ? DEFAULT_CONFIG.historySize : 0
						})}
				/>
				<span>
					Keep a history of what you asked
					<span class="dim small block">Background talk is never kept.</span>
				</span>
			</label>
			{#if confirmClear}
				<div class="confirm" role="group" aria-labelledby="clear-question">
					<p id="clear-question">
						Clear the whole history? This cannot be undone. Idea notes stay in their folder.
					</p>
					<div class="buttons">
						<button class="ghost" type="button" onclick={clearHistory}>Clear history</button>
						<button class="ghost" type="button" onclick={() => (confirmClear = false)}
							>Keep it</button
						>
					</div>
				</div>
			{:else}
				<div>
					<button class="ghost" type="button" onclick={() => (confirmClear = true)}
						>Clear history</button
					>
				</div>
			{/if}
		</section>

		{#if status}
			<section aria-labelledby="running">
				<h2 id="running">Running</h2>
				<dl>
					<dt>Speech</dt>
					<dd>
						{status.engines.listen}{status.engines.request
							? `, requests: ${status.engines.request}`
							: ''}
					</dd>
					<dt>Local model</dt>
					<dd>{status.engines.gate ?? 'Off: only the name and idea phrases count'}</dd>
					<dt>Processor</dt>
					<dd>{status.stats.cpuPercent}% of one core</dd>
					<dt>Memory</dt>
					<dd>{status.stats.rssMb} MB</dd>
					<dt>Heard</dt>
					<dd>
						{status.stats.utterances} times someone spoke, {status.stats.gated} for Lull
					</dd>
				</dl>
			</section>
		{/if}
	</div>
{/if}

<style>
	.settings {
		display: grid;
		gap: 36px;
		max-width: 640px;
	}

	h1 {
		font-size: 32px;
		font-weight: 300;
		color: var(--lull-silver);
	}

	section {
		display: grid;
		gap: 14px;
	}

	h2 {
		font-size: 15px;
		font-weight: 400;
		color: var(--lull-soft);
	}

	.options {
		display: grid;
		gap: 4px;
	}

	.download {
		display: grid;
		gap: 8px;
	}

	progress {
		width: 100%;
		height: 4px;
		border: 0;
		border-radius: var(--lull-radius);
		appearance: none;
		background: var(--lull-track);
	}

	progress::-webkit-progress-bar {
		background: var(--lull-track);
	}

	progress::-webkit-progress-value {
		background: var(--lull-silver);
	}

	.option {
		display: grid;
		gap: 2px;
		padding: 12px 16px;
		border: 0;
		border-radius: var(--lull-radius);
		background: var(--lull-surface);
		text-align: left;
		color: var(--lull-mid);
	}

	.option:hover {
		background: var(--lull-hover);
	}

	.option[aria-checked='true'] {
		background: var(--lull-elevated);
		box-shadow: inset 2px 0 0 var(--lull-silver);
	}

	.option[aria-checked='true'] .name {
		color: var(--lull-silver);
		font-weight: 500;
	}

	.text {
		display: grid;
		gap: 6px;
	}

	.check {
		display: flex;
		align-items: flex-start;
		gap: 14px;
		min-height: 32px;
		color: var(--lull-mid);
		cursor: pointer;
	}

	.check input {
		margin-top: 5px;
	}

	.block {
		display: block;
	}

	.confirm {
		display: grid;
		gap: 10px;
		padding: 14px 16px;
		background: var(--lull-surface);
		color: var(--lull-silver);
		font-weight: 500;
	}

	.buttons {
		display: flex;
		gap: 8px;
	}

	.path {
		overflow-wrap: anywhere;
	}

	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 6px 20px;
		margin: 0;
	}

	dt {
		color: var(--lull-dim);
	}

	dd {
		margin: 0;
		color: var(--lull-mid);
	}
</style>
