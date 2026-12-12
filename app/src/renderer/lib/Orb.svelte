<script lang="ts" module>
	export type OrbState =
		| 'offline'
		| 'muted'
		| 'listening'
		| 'speaking'
		| 'capturing'
		| 'thinking'
		| 'followup'
		| 'talking';
</script>

<script lang="ts">
	let { state }: { state: OrbState } = $props();
</script>

<!-- A calm sign of what Lull is doing. It shows that someone talks, never what. -->
<div class="orb {state}" aria-hidden="true">
	<div class="core"></div>
</div>

<style>
	.orb {
		position: relative;
		width: 112px;
		height: 112px;
		flex: none;
		border-radius: 50%;
		transition: box-shadow 400ms ease;
	}

	.orb::before {
		content: '';
		position: absolute;
		inset: -6px;
		border-radius: 50%;
		opacity: 0;
		transition: opacity 400ms ease;
	}

	.core {
		position: absolute;
		inset: 0;
		border-radius: 50%;
		background: radial-gradient(
			circle at 50% 35%,
			var(--lull-hover-strong),
			var(--lull-surface) 72%
		);
		transition:
			background 400ms ease,
			transform 400ms ease;
	}

	.listening {
		box-shadow: 0 0 48px rgba(230, 231, 234, 0.05);
	}

	.listening .core {
		background: radial-gradient(circle at 50% 35%, var(--lull-track), var(--lull-surface) 72%);
		animation: breathe 6s ease-in-out infinite;
	}

	.speaking {
		box-shadow: 0 0 52px rgba(230, 231, 234, 0.08);
	}

	.speaking .core {
		background: radial-gradient(circle at 50% 35%, var(--lull-quiet), var(--lull-elevated) 72%);
		transform: scale(1.03);
	}

	.capturing .core {
		background: radial-gradient(circle at 50% 30%, #f2f3f5, var(--lull-mid) 60%, var(--lull-soft));
		animation: breathe 2.4s ease-in-out infinite;
	}

	.capturing {
		box-shadow: 0 0 56px rgba(230, 231, 234, 0.16);
	}

	.thinking::before {
		opacity: 1;
		background: conic-gradient(
			from 0deg,
			transparent 0deg,
			var(--lull-silver) 70deg,
			transparent 140deg
		);
		mask: radial-gradient(circle, transparent 57px, #000 58px);
		animation: spin 1.6s linear infinite;
	}

	.thinking .core {
		background: radial-gradient(circle at 50% 35%, var(--lull-track), var(--lull-surface) 72%);
	}

	.followup::before {
		opacity: 1;
		background: var(--lull-quiet);
		mask: radial-gradient(circle, transparent 57px, #000 58px);
	}

	.followup .core {
		background: radial-gradient(circle at 50% 35%, var(--lull-track), var(--lull-elevated) 72%);
	}

	/* Lull talks: rings go out from it, the way sound is drawn. */
	.talking {
		box-shadow: 0 0 56px rgba(230, 231, 234, 0.12);
	}

	.talking::before {
		opacity: 1;
		border: 1px solid var(--lull-mid);
		animation: ripple 1.8s ease-out infinite;
	}

	.talking .core {
		background: radial-gradient(circle at 50% 35%, var(--lull-quiet), var(--lull-elevated) 72%);
		animation: breathe 1.2s ease-in-out infinite;
	}

	.muted .core,
	.offline .core {
		background: var(--lull-surface);
	}

	/* Muted: a quiet line across, the way a closed microphone is drawn. */
	.muted .core::after {
		content: '';
		position: absolute;
		left: 50%;
		top: 18%;
		width: 2px;
		height: 64%;
		background: var(--lull-quiet);
		transform: rotate(45deg);
	}

	@keyframes breathe {
		0%,
		100% {
			transform: scale(1);
		}
		50% {
			transform: scale(1.025);
		}
	}

	@keyframes ripple {
		from {
			transform: scale(0.95);
			opacity: 0.7;
		}
		to {
			transform: scale(1.22);
			opacity: 0;
		}
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
