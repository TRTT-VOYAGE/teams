import { readRuntimeEnv } from '@/env-config';

/** Explicit operator choice. A configured API, a model or a personal preference never selects this mode. */
export function connectedAssistantEnabled(): boolean {
	return readRuntimeEnv('NEXT_PUBLIC_GAUZY_SI_CHAT_ENABLED') === 'true';
}
