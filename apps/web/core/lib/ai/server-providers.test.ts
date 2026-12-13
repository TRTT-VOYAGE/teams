/**
 * @jest-environment node
 */
import { paidLanguageLinks } from './server-providers';

describe('paidLanguageLinks: OpenAI model', () => {
	const env = process.env;

	beforeEach(() => {
		process.env = { ...env, OPENAI_API_KEY: 'test-key' };
		delete process.env.OPENROUTER_API_KEY;
		delete process.env.OPENAI_CHAT_MODEL;
	});

	afterAll(() => {
		process.env = env;
	});

	const openAiModelId = () => (paidLanguageLinks()[0].model as { modelId: string }).modelId;

	it('defaults to a model OpenAI still serves', () => {
		expect(openAiModelId()).toBe('gpt-6.1-terra');
	});

	it('keeps the configured OPENAI_CHAT_MODEL', () => {
		process.env.OPENAI_CHAT_MODEL = 'my-model';

		expect(openAiModelId()).toBe('my-model');
	});
});
