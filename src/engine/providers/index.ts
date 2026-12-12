import type { Config } from '../../core/config.ts';
import type { ProviderId } from '../../core/types.ts';
import { antigravityProvider } from './antigravity.ts';
import { claudeProvider, writeMcpConfig } from './claude.ts';
import { codexProvider } from './codex.ts';
import type { Provider } from './provider.ts';

export function createProviders(config: Config): Record<ProviderId, Provider> {
	return {
		claude: claudeProvider(config.providers.claude, writeMcpConfig(config.tools.servers)),
		codex: codexProvider(config.providers.codex),
		antigravity: antigravityProvider(config.providers.antigravity)
	};
}

export { ProviderError, type Provider } from './provider.ts';
