<script lang="ts">
	import {
		DEFAULT_CONFIG,
		hearsDutch,
		PARAKEET_THREADS,
		VOICE_MODEL,
		type SpeechConfig,
		type VoiceId
	} from '../../../../src/core/config.ts';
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

	const welcome = $derived(config?.welcome.items ?? []);
	let wanted = $state('');

	async function addWelcome(event: SubmitEvent) {
		event.preventDefault();
		const item = wanted.trim();
		if (!item) return;
		await lull.configure({ welcome: { enabled: true, items: [...welcome, item] } });
		if (!lull.error) wanted = '';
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
				'Parakeet, a 464 MB download. About 1 GB of memory and eleven times the processor time per sentence.',
			listen: { engine: 'parakeet-v3', threads: PARAKEET_THREADS }
		}
	];
	const language = $derived(config && hearsDutch(config.listen) ? 'nl' : 'en');
	const sail = $derived(config?.wakeWords.some((name) => name.trim().toLowerCase() === 'sail'));
	const downloads = $derived(status?.download ?? null);
	const download = $derived(downloads?.model === VOICE_MODEL ? null : downloads);
	const downloadFailed = $derived(status?.problems.some((p) => p.code === 'download') ?? false);
	const mb = (bytes: number) => Math.round(bytes / 2 ** 20);

	const VOICE_ROWS: { label: string; voices: { id: VoiceId; name: string }[] }[] = [
		{
			label: "Women's voices",
			voices: [
				{ id: 'F1', name: 'Calm' },
				{ id: 'F2', name: 'Bright' },
				{ id: 'F3', name: 'Clear' },
				{ id: 'F4', name: 'Crisp' },
				{ id: 'F5', name: 'Gentle' }
			]
		},
		{
			label: "Men's voices",
			voices: [
				{ id: 'M1', name: 'Lively' },
				{ id: 'M2', name: 'Deep' },
				{ id: 'M3', name: 'Polished' },
				{ id: 'M4', name: 'Soft' },
				{ id: 'M5', name: 'Warm' }
			]
		}
	];
	const voiceDownload = $derived(downloads?.model === VOICE_MODEL ? downloads : null);
	const voiceProblem = $derived(
		status?.problems.find((p) => p.code === 'voice' || p.code === 'player') ?? null
	);
	const voiceReady = $derived(status?.engines.voice != null);

	async function pickVoice(id: VoiceId) {
		if (config?.speak.voice !== id) await lull.configure({ speak: { voice: id } });
		void lull.previewVoice();
	}

	const SPEEDS = [
		{ speed: 0.85, name: 'Slower' },
		{ speed: 1, name: 'Normal' },
		{ speed: 1.15, name: 'Faster' },
		{ speed: 1.3, name: 'Fastest' }
	];

	async function pickSpeed(speed: number) {
		if (config?.speak.speed !== speed) await lull.configure({ speak: { speed } });
		void lull.previewVoice();
	}

	$effect(() => {
		void lull.listSpeakers();
		const timer = setInterval(lull.listSpeakers, 3000);
		return () => clearInterval(timer);
	});

	const picked = $derived(config?.speakers ?? []);
	const systemDefault = $derived(lull.speakers?.find((s) => s.default) ?? null);

	const followUp = $derived((config?.timing.followUpMs ?? 0) > 0);
	const keepHistory = $derived((config?.historySize ?? 0) > 0);
</script>

{#snippet removable(text: string, remove: () => void)}
	<div class="item">
		<span>{text}</span>
		<button class="ghost" type="button" aria-label={`Remove ${text}`} onclick={remove}
			>Remove</button
		>
	</div>
{/snippet}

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
				Sail starts the app you are signed in to. It never sees your password or a key.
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
						Sees your T3 Code projects and threads, and starts a thread or sends a message when you
						ask. After a web page or an email in the same conversation, it asks you first.
					</span>
				</span>
			</label>
			<label class="check">
				<input
					type="checkbox"
					checked={config.tools.desktop}
					onchange={(e) => lull.configure({ tools: { desktop: e.currentTarget.checked } })}
				/>
				<span>
					Apps and sound
					<span class="dim small block">
						Opens apps, plays, pauses and skips music, and sets the volume when you ask. After a web
						page or an email in the same conversation, it asks you first.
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
			<div class="list">
				<span>Files it may read</span>
				{#each config.tools.files as file (file)}
					{@render removable(file, () =>
						lull.configure({ tools: { files: config.tools.files.filter((f) => f !== file) } })
					)}
				{/each}
				<p class="dim small">
					Ask Sail about a Markdown or text file, such as your todo list. It asks before it reads a
					new one.
				</p>
			</div>
		</section>

		<section aria-labelledby="welcome">
			<h2 id="welcome">When your computer starts</h2>
			{#if welcome.length}
				<label class="check">
					<input
						type="checkbox"
						checked={config.welcome.enabled}
						onchange={(e) => lull.configure({ welcome: { enabled: e.currentTarget.checked } })}
					/>
					<span>
						Welcome me
						<span class="dim small block">
							Once after each start, when you are logged in and online. Sail tells you:
						</span>
					</span>
				</label>
				<div class="list">
					{#each welcome as item, i (i)}
						{@render removable(item, () =>
							lull.configure({ welcome: { items: welcome.filter((_, at) => at !== i) } })
						)}
					{/each}
				</div>
			{/if}
			<form class="add" onsubmit={addWelcome}>
				<input
					class="field"
					bind:value={wanted}
					placeholder="The weather in Antwerp"
					aria-label="Something Sail tells you when your computer starts"
					maxlength="300"
				/>
				<button class="voice" type="submit" disabled={!wanted.trim()}>Add</button>
			</form>
			{#if welcome.length}
				<div>
					{#if status?.phase === 'talking' && status.route}
						<button class="voice" type="button" onclick={lull.cancel}>Stop</button>
					{:else}
						<button
							class="voice"
							type="button"
							disabled={status?.phase === 'thinking'}
							onclick={lull.welcome}
						>
							{status?.phase === 'thinking' ? 'Looking it up' : 'Say it now'}
						</button>
					{/if}
				</div>
			{/if}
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
						Until it is done, Sail listens in English.
					</p>
				</div>
			{:else if downloadFailed}
				<p class="small" role="status">
					Sail could not set up the speech model for Dutch, so it listens in English. Choose English
					and Dutch again to try once more.
				</p>
			{:else}
				<p class="dim small">Sail answers in the language you speak.</p>
			{/if}
		</section>

		<section aria-labelledby="voice">
			<h2 id="voice">Reading aloud</h2>
			<label class="check">
				<input
					type="checkbox"
					checked={config.speak.enabled}
					onchange={(e) => lull.configure({ speak: { enabled: e.currentTarget.checked } })}
				/>
				<span>
					Read answers aloud
					<span class="dim small block">
						When you ask out loud. Typed questions stay quiet. Say "stop" to cut it short.
					</span>
				</span>
			</label>
			{#if config.speak.enabled}
				{#each VOICE_ROWS as row (row.label)}
					<div class="voices">
						<span class="dim small">{row.label}</span>
						<div class="row" role="radiogroup" aria-label={row.label}>
							{#each row.voices as v (v.id)}
								<button
									type="button"
									class="voice"
									role="radio"
									aria-checked={config.speak.voice === v.id}
									disabled={!voiceReady}
									onclick={() => pickVoice(v.id)}>{v.name}</button
								>
							{/each}
						</div>
					</div>
				{/each}
				<div class="voices">
					<span class="dim small">Speed</span>
					<div class="row" role="radiogroup" aria-label="Speed">
						{#each SPEEDS as s (s.speed)}
							<button
								type="button"
								class="voice"
								role="radio"
								aria-checked={config.speak.speed === s.speed}
								disabled={!voiceReady}
								onclick={() => pickSpeed(s.speed)}>{s.name}</button
							>
						{/each}
					</div>
				</div>
				{#if voiceDownload}
					<div class="download" role="status">
						<progress max={voiceDownload.total || undefined} value={voiceDownload.done}></progress>
						<p class="small">
							{voiceDownload.total && voiceDownload.done >= voiceDownload.total
								? 'Unpacking the voice.'
								: `Downloading the voice, ${mb(voiceDownload.done)}${voiceDownload.total ? ` of ${mb(voiceDownload.total)}` : ''} MB.`}
							Until it is done, answers are only shown.
						</p>
					</div>
				{:else if voiceProblem}
					<p class="small" role="status">{voiceProblem.message}</p>
				{:else if voiceReady}
					<p class="dim small">
						Choose a voice or a speed to hear it. Every voice speaks English and Dutch.
					</p>
				{:else}
					<p class="dim small">The voice is waiting for the speech model to download first.</p>
				{/if}
			{/if}
		</section>

		<section aria-labelledby="speakers">
			<h2 id="speakers">Speakers</h2>
			<label class="check">
				<input
					type="checkbox"
					checked={!picked.length}
					onchange={(e) => {
						e.currentTarget.checked = true;
						if (picked.length) void lull.configure({ speakers: [] });
					}}
				/>
				<span>
					System default
					<span class="dim small block">
						Follows your sound settings{systemDefault ? `, now ${systemDefault.description}` : ''}.
					</span>
				</span>
			</label>
			{#each lull.speakers ?? [] as output (output.name)}
				<label class="check">
					<input
						type="checkbox"
						checked={picked.includes(output.name)}
						onchange={(e) =>
							lull.configure({
								speakers: e.currentTarget.checked
									? [...picked, output.name]
									: picked.filter((name) => name !== output.name)
							})}
					/>
					<span class="device">
						{output.description}
						{#if !output.connected}
							<span class="dim small block">Not connected. Sail skips it until it is back.</span>
						{/if}
					</span>
				</label>
			{/each}
			{#if lull.speakersError}
				<p class="small" role="status">
					Sail could not list the speakers, so it uses the system default. {lull.speakersError}
				</p>
			{:else}
				<p class="dim small">
					Sail talks and chimes on every device you pick, all at once. When none of them is
					connected, it uses the system default.
				</p>
			{/if}
			{#if config.speak.enabled && voiceReady}
				<div>
					{#if status?.phase === 'talking'}
						<button class="voice" type="button" onclick={lull.cancel}>Stop</button>
					{:else}
						<button class="voice" type="button" onclick={lull.previewVoice}>Test the voice</button>
					{/if}
				</div>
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
					Separate names with commas. A name can be more than one word, like "mister AI".{sail
						? ' "Sail" also counts when the speech model writes "sale".'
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
						>For a few seconds, "and what about..." needs no "Hey {status?.name || 'Sail'}".</span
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
				<span>Chimes when Sail listens and answers</span>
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
					<dt>Voice</dt>
					<dd>{status.engines.voice ?? 'Off'}</dd>
					<dt>Processor</dt>
					<dd>{status.stats.cpuPercent}% of one core</dd>
					<dt>Memory</dt>
					<dd>{status.stats.rssMb} MB</dd>
					<dt>Heard</dt>
					<dd>
						{status.stats.utterances} times someone spoke, {status.stats.gated} for Sail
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

	.voices {
		display: grid;
		gap: 6px;
	}

	.row {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
		gap: 4px;
	}

	.voice {
		padding: 10px 12px;
		border: 0;
		border-radius: var(--lull-radius);
		background: var(--lull-surface);
		color: var(--lull-mid);
	}

	.voice:hover:not(:disabled) {
		background: var(--lull-hover);
	}

	.voice[aria-checked='true'] {
		background: var(--lull-elevated);
		box-shadow: inset 0 -2px 0 var(--lull-silver);
		color: var(--lull-silver);
		font-weight: 500;
	}

	.voice:disabled {
		opacity: 0.5;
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

	.list {
		display: grid;
		gap: 4px;
	}

	.item {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 4px 0 4px 16px;
		border-radius: var(--lull-radius);
		background: var(--lull-surface);
		overflow-wrap: anywhere;
	}

	.add {
		display: flex;
		gap: 8px;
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

	.path,
	.device {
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
