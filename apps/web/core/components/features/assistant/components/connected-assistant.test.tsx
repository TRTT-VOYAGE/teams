/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { companyConsultations, type CompanyAnswer } from '@ever-teams/services';
import { ConnectedAssistant } from './connected-assistant';

const mockScope = { org: 'first', owner: 'member', team: 'one' };
jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
jest.mock('@/core/components/duplicated-components/_button', () => ({ Button: 'button' }));
jest.mock('@/core/components/icons', () => ({ ArrowUp: 'span', Stop: 'span' }));
jest.mock('@/core/stores', () => ({ activeTeamIdState: 'team', activeWorkspaceIdState: 'tenant', userState: 'user' }));
jest.mock('jotai', () => ({
	useAtomValue: (name: string) => (name === 'team' ? mockScope.team : name === 'user' ? { id: 'member' } : 'tenant')
}));
jest.mock('@/core/lib/auth/tab-organization', () => ({
	TAB_SCOPE_CHANGED_EVENT: 'scope',
	TAB_TEAM_HEADER: 'x-tab-team-id',
	tabScope: () => ({ held: false }),
	requestAccessToken: () => 'fixture'
}));
jest.mock('@/core/lib/helpers/cookies', () => ({
	getTenantIdCookie: () => 'tenant',
	getOrganizationIdCookie: () => mockScope.org
}));
jest.mock('@/core/lib/auth/jwt-utils', () => ({
	decodeJWT: () => ({
		id: mockScope.owner,
		tenantId: 'tenant',
		organizationId: mockScope.org,
		exp: Date.now() / 1000 + 120
	})
}));
jest.mock('@ever-teams/services', () => ({ companyConsultations: { available: jest.fn(), ask: jest.fn() } }));

const client = jest.mocked(companyConsultations);
const result = { answer: 'Approved guide', evidence: [{ source: 'gauzy', recordId: 'manual', observedAt: 100 }] };
async function submit() {
	const input = await screen.findByRole('textbox');
	fireEvent.change(input, { target: { value: 'Which guide?' } });
	fireEvent.click(screen.getByRole('button', { name: 'chatView.SEND' }));
}
function changeScope(next: Partial<typeof mockScope>) {
	act(() => {
		Object.assign(mockScope, next);
		window.dispatchEvent(new Event('scope'));
	});
}

describe('connected assistant', () => {
	beforeAll(() => {
		if (!AbortSignal.timeout)
			Object.defineProperty(AbortSignal, 'timeout', { value: () => new AbortController().signal });
		if (!AbortSignal.any) Object.defineProperty(AbortSignal, 'any', { value: ([signal]: AbortSignal[]) => signal });
		if (!crypto.randomUUID)
			Object.defineProperty(crypto, 'randomUUID', { value: () => '22222222-2222-4222-8222-222222222222' });
	});
	beforeEach(() => {
		Object.assign(mockScope, { org: 'first', owner: 'member', team: 'one' });
		client.available.mockReset().mockResolvedValue(true);
		client.ask.mockReset().mockResolvedValue(result);
	});
	it('never sends stored history, personal settings, voice or files, and clears answers on account change', async () => {
		const stored = jest.spyOn(Storage.prototype, 'getItem');
		const write = jest.spyOn(Storage.prototype, 'setItem');
		render(<ConnectedAssistant />);
		await submit();
		expect(await screen.findByText('Approved guide')).toBeTruthy();
		expect(screen.getByText('manual')).toBeTruthy();
		expect(client.ask.mock.calls[0][2]).toEqual({
			question: 'Which guide?',
			conversationId: expect.any(String),
			requestId: expect.any(String)
		});
		expect(document.querySelector('input[type=file]')).toBeNull();
		expect(stored).not.toHaveBeenCalled();
		expect(write).not.toHaveBeenCalled();
		changeScope({ owner: 'next-user' });
		expect(screen.queryByText('Approved guide')).toBeNull();
		expect(screen.queryByRole('textbox')).toBeNull();
	});
	afterEach(() => {
		jest.restoreAllMocks();
	});
	it('aborts on organization switch and drops an already dispatched result', async () => {
		let release!: (reply: CompanyAnswer) => void;
		client.ask.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = resolve;
				})
		);
		render(<ConnectedAssistant />);
		await submit();
		const signal = client.ask.mock.calls[0][1];
		changeScope({ org: 'other' });
		expect(signal.aborted).toBe(true);
		await act(async () => release(result));
		expect(screen.queryByText('Approved guide')).toBeNull();
		expect(((await screen.findByRole('textbox')) as HTMLTextAreaElement).value).toBe('');
		expect(client.available.mock.calls.at(-1)?.[0]['x-expected-organization']).toBe('other');
		expect(client.ask).toHaveBeenCalledTimes(1);
	});
	it('shows no diagnostics or retries after an incomplete turn and never enables a denied composer', async () => {
		client.ask.mockRejectedValueOnce(new Error('protected details'));
		render(<ConnectedAssistant />);
		await submit();
		expect(await screen.findByText('chatView.COMPANY_UNAVAILABLE')).toBeTruthy();
		expect(screen.queryByText(/protected details/)).toBeNull();
		client.available.mockResolvedValue(false);
		changeScope({ org: 'denied' });
		await screen.findByText('chatView.COMPANY_UNAVAILABLE');
		expect(screen.queryByRole('textbox')).toBeNull();
		expect(client.ask).toHaveBeenCalledTimes(1);
	});
});
