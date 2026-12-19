/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { companyConsultations, type CompanyAnswer } from '@ever-teams/services';
import { ConnectedAssistant } from './connected-assistant';

const mockScope = { org: 'first', owner: 'member', team: 'one' };
let mockHeldTeam: string | undefined;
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
	tabScope: () =>
		mockHeldTeam
			? { held: true, organizationId: mockScope.org, teamId: mockHeldTeam, accessToken: 'held' }
			: { held: false },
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
// Virtual: the package resolves to its dist folder, which is not built when only the web tests run.
jest.mock('@ever-teams/services', () => ({ companyConsultations: { available: jest.fn(), ask: jest.fn() } }), {
	virtual: true
});

const client = jest.mocked(companyConsultations);
const result = { answer: 'Approved guide', evidence: [{ source: 'gauzy', recordId: 'manual', observedAt: 100 }] };
async function submit() {
	const input = await screen.findByRole('textbox');
	fireEvent.change(input, { target: { value: 'Which guide?' } });
	await act(async () => {
		fireEvent.click(screen.getByRole('button', { name: 'chatView.SEND' }));
	});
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
	afterEach(() => {
		mockHeldTeam = undefined;
		jest.restoreAllMocks();
	});
	beforeEach(() => {
		Object.assign(mockScope, { org: 'first', owner: 'member', team: 'one' });
		client.available.mockReset().mockResolvedValue(true);
		client.ask.mockReset().mockResolvedValue(result);
	});
	it('names this tab’s team for both operations without forwarding a bearer from the shared session', async () => {
		render(<ConnectedAssistant />);
		await submit();
		expect(await screen.findByText('Approved guide')).toBeTruthy();
		for (const context of [client.available.mock.calls[0][0], client.ask.mock.calls[0][0]]) {
			expect(context).toMatchObject({ 'x-expected-team': 'one', 'x-tab-team-id': 'one' });
			expect(context).not.toHaveProperty('Authorization');
		}
	});

	it('catches a stale held team before sending a question and shows only the generic refusal', async () => {
		mockHeldTeam = 'one';
		render(<ConnectedAssistant />);
		await screen.findByRole('textbox');
		expect(client.available.mock.calls[0][0]).toMatchObject({
			Authorization: 'Bearer held',
			'x-tab-team-id': 'one'
		});
		mockHeldTeam = 'two';
		await submit();
		expect(await screen.findByText('chatView.COMPANY_UNAVAILABLE')).toBeTruthy();
		expect(client.ask).not.toHaveBeenCalled();
		expect(screen.queryByText('Scope changed')).toBeNull();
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
	it('keeps a replacement request active when the stopped request finishes late', async () => {
		let first!: (reply: CompanyAnswer) => void;
		let second!: (reply: CompanyAnswer) => void;
		client.ask
			.mockImplementationOnce(
				() =>
					new Promise<CompanyAnswer>((resolve) => {
						first = resolve;
					})
			)
			.mockImplementationOnce(
				() =>
					new Promise<CompanyAnswer>((resolve) => {
						second = resolve;
					})
			);
		render(<ConnectedAssistant />);
		await submit();
		fireEvent.click(screen.getByRole('button', { name: 'chatView.STOP' }));
		expect(client.ask.mock.calls[0][1].aborted).toBe(true);
		await submit();
		await act(async () => first(result));
		expect(screen.queryByText('Approved guide')).toBeNull();
		expect(screen.getByRole('button', { name: 'chatView.STOP' })).toBeTruthy();
		expect(client.ask.mock.calls[1][1].aborted).toBe(false);
		await act(async () => second({ ...result, answer: 'Replacement' }));
		expect(screen.getByText('Replacement')).toBeTruthy();
	});
	it('aborts a pending consultation when unmounted', async () => {
		let finish!: (reply: CompanyAnswer) => void;
		client.ask.mockImplementationOnce(
			() =>
				new Promise<CompanyAnswer>((resolve) => {
					finish = resolve;
				})
		);
		const view = render(<ConnectedAssistant />);
		await submit();
		view.unmount();
		expect(client.ask.mock.calls[0][1].aborted).toBe(true);
		await act(async () => finish(result));
		expect(screen.queryByText('Approved guide')).toBeNull();
	});
	it('clears the answer and evidence after one minute', async () => {
		jest.useFakeTimers();
		try {
			render(<ConnectedAssistant />);
			await submit();
			expect(screen.getByText('Approved guide')).toBeTruthy();
			act(() => jest.advanceTimersByTime(59999));
			expect(screen.getByText('manual')).toBeTruthy();
			act(() => jest.advanceTimersByTime(1));
			expect(screen.queryByText('Approved guide')).toBeNull();
			expect(screen.queryByText('manual')).toBeNull();
		} finally {
			jest.useRealTimers();
		}
	});
});
