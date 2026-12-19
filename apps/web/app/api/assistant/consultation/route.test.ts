import { companyConsultations, readCompanyAnswer } from '@ever-teams/services';
import { authenticatedGuard } from '@/core/services/server/guards/authenticated-guard-app';
import { GET, POST } from './route';

// Exercise the real service codec directly, including before the workspace has built dist.
jest.mock(
	'@ever-teams/services',
	() => jest.requireActual('../../../../../../packages/services/src/company-consultation'),
	{ virtual: true }
);
jest.mock('@/core/constants/config/constants', () => ({ GAUZY_API_SERVER_URL: 'https://gauzy.example/api' }));
jest.mock('@/core/services/server/guards/authenticated-guard-app', () => ({ authenticatedGuard: jest.fn() }));
jest.mock('@/core/lib/ai/rate-limit', () => ({ takeAiCall: () => ({ allowed: true }) }));
jest.mock('@/env-config', () => ({ readRuntimeEnv: (name: string) => process.env[name] }));

const organizationId = '11111111-1111-4111-8111-111111111111';
const conversationId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const auth = {
	user: { id: 'local', tenantId: 'tenant' },
	tenantId: 'tenant',
	organizationId,
	teamId: 'team',
	access_token: 'synthetic-member'
};
const headers = {
	'x-expected-tenant': 'tenant',
	'x-expected-organization': organizationId,
	'x-expected-user': 'local',
	'x-expected-team': 'team'
};
const input = { conversationId, requestId, question: 'Which guide?' };
const result = { answer: 'Approved guide', evidence: [{ source: 'gauzy', recordId: 'item', observedAt: 100 }] };
const event = { type: 'data-consultation', transient: true, id: requestId, data: result };
const chunk = (data: unknown) => 'data: ' + JSON.stringify(data) + '\n\n';
const done = 'data: [DONE]\n\n';
const stream = (text: string) =>
	new Response(text, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
const req = (data?: unknown, extra: Record<string, string> = {}) =>
	new Request('https://app.example/api/assistant/consultation', {
		method: data ? 'POST' : 'GET',
		headers: { ...headers, 'Content-Type': 'application/json', ...extra },
		...(data ? { body: JSON.stringify(data) } : {})
	});

describe('connected Gauzy consultations', () => {
	const previous = process.env;
	const originalFetch = global.fetch;
	const check = authenticatedGuard as jest.Mock;
	const send = jest.fn<Promise<Response>, [string, RequestInit]>();
	beforeEach(() => {
		process.env = {
			...previous,
			NEXT_PUBLIC_GAUZY_SI_CHAT_ENABLED: 'true',
			GAUZY_API_SERVER_URL: 'https://gauzy.example'
		};
		check.mockReset().mockResolvedValue(auth);
		send.mockReset();
		global.fetch = send as unknown as typeof fetch;
	});
	afterEach(() => {
		process.env = previous;
		global.fetch = originalFetch;
	});

	it('requires the exact opt-in and explicit Gauzy address before any session or provider call', async () => {
		for (const value of ['', '1', 'True', 'false', ' true']) {
			process.env.NEXT_PUBLIC_GAUZY_SI_CHAT_ENABLED = value;
			expect((await POST(req(input))).status).toBe(404);
		}
		process.env.NEXT_PUBLIC_GAUZY_SI_CHAT_ENABLED = 'true';
		for (const value of ['', 'https://other.example', 'https://gauzy.example/path', 'http://gauzy.example']) {
			process.env.GAUZY_API_SERVER_URL = value;
			process.env.NEXT_PUBLIC_GAUZY_API_SERVER_URL = '';
			expect((await GET(req())).status).toBe(503);
		}
		expect(check).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it('requires the current team or an explicit no-team expectation', async () => {
		const missing = req();
		missing.headers.delete('x-expected-team');
		expect((await GET(missing)).status).toBe(403);
		expect((await GET(req(undefined, { 'x-expected-team': '' }))).status).toBe(403);
		check.mockResolvedValue({ ...auth, teamId: undefined });
		expect((await GET(req())).status).toBe(403);
		expect(send).not.toHaveBeenCalled();
		send.mockResolvedValueOnce(Response.json({ available: true }));
		expect((await GET(req(undefined, { 'x-expected-team': '' }))).status).toBe(200);
	});

	it('verifies a different team in this organization for each tab check and question', async () => {
		const tab = { 'x-tab-team-id': requestId, 'x-expected-team': requestId };
		const membership = {
			id: requestId,
			tenantId: 'tenant',
			organizationId,
			isActive: true,
			members: [{ employeeId: 'employee', isActive: true }]
		};
		check.mockResolvedValue({ ...auth, user: { ...auth.user, employee: { id: 'employee' } } });
		send.mockResolvedValueOnce(Response.json(membership))
			.mockResolvedValueOnce(Response.json({ available: true }))
			.mockResolvedValueOnce(Response.json(membership))
			.mockResolvedValueOnce(stream(chunk(event) + done));
		expect((await GET(req(undefined, tab))).status).toBe(200);
		expect(await readCompanyAnswer(await POST(req(input, tab)), requestId)).toEqual(result);
		for (const i of [0, 2]) {
			const [url, options] = send.mock.calls[i];
			const target = new URL(url);
			expect(target.origin + target.pathname).toBe('https://gauzy.example/api/organization-team/' + requestId);
			expect(target.searchParams.get('relations[0]')).toBe('members');
			expect(options).toMatchObject({
				method: 'GET',
				cache: 'no-store',
				credentials: 'omit',
				redirect: 'error',
				headers: {
					Authorization: 'Bearer synthetic-member',
					'Tenant-Id': 'tenant',
					'Organization-Id': organizationId
				}
			});
			expect(options.body).toBeUndefined();
			expect(JSON.stringify(send.mock.calls[i + 1][1].headers)).not.toContain('x-tab-team-id');
		}
	});

	it('rejects stale tab context before any call and refuses a membership lost after the availability check', async () => {
		const tab = { 'x-tab-team-id': requestId, 'x-expected-team': requestId };
		expect((await GET(req(undefined, tab))).status).toBe(403);
		check.mockResolvedValue({ ...auth, user: { ...auth.user, employee: { id: 'employee' } } });
		const mismatches: Record<string, string>[] = [
			{ 'x-expected-team': 'team' },
			{ 'x-tab-team-id': 'wrong' },
			{ 'x-expected-organization': requestId },
			{ 'x-expected-user': 'different' },
			{ 'x-expected-tenant': 'other' },
			{ authorization: 'Bearer rejected-tab' }
		];
		for (const mismatch of mismatches) {
			expect((await POST(req(input, { ...tab, ...mismatch }))).status).toBe(403);
		}
		expect(send).not.toHaveBeenCalled();
		const team = {
			id: requestId,
			tenantId: 'tenant',
			organizationId,
			isActive: true,
			members: [{ employeeId: 'employee', isActive: true }]
		};
		send.mockResolvedValueOnce(Response.json(team)).mockResolvedValueOnce(Response.json({ available: true }));
		expect((await GET(req(undefined, tab))).status).toBe(200);
		for (const changed of [
			{ id: conversationId },
			{ organizationId: conversationId },
			{ tenantId: 'other' },
			{ isArchived: true },
			{ isActive: false },
			{ deletedAt: '2026-01-10' },
			{ members: [] },
			{ members: [{ employeeId: 'foreign', isActive: true }] },
			{ members: [{ employeeId: 'employee', isActive: false }] },
			{ members: [{ employeeId: 'employee', isActive: true, isArchived: true }] },
			{ members: [{ employeeId: 'employee', isActive: true, deletedAt: '2026-01-10' }] }
		]) {
			send.mockResolvedValueOnce(Response.json({ ...team, ...changed }));
			expect((await POST(req(input, tab))).status).toBe(403);
		}
		send.mockResolvedValueOnce(new Response(null, { status: 403 }));
		expect((await POST(req(input, tab))).status).toBe(403);
		expect(send.mock.calls.every(([, options]) => options.method === 'GET')).toBe(true);
	});

	it('distinguishes an unreadable membership service from a denied team and never forwards the question', async () => {
		const tab = { 'x-tab-team-id': requestId, 'x-expected-team': requestId };
		check.mockResolvedValue({ ...auth, user: { ...auth.user, employee: { id: 'employee' } } });
		send.mockRejectedValueOnce(new TypeError('redirect blocked'))
			.mockResolvedValueOnce(new Response('{'))
			.mockResolvedValueOnce(new Response(null, { status: 401 }));
		for (const expected of [503, 503, 403]) {
			const response = await POST(req(input, tab));
			expect(response.status).toBe(expected);
			expect(await response.json()).toEqual({ available: false });
		}
		expect(send).toHaveBeenCalledTimes(3);
		expect(send.mock.calls.every(([, options]) => options.method === 'GET')).toBe(true);
	});

	it('uses the live scoped user and projects only local availability and a completed answer', async () => {
		send.mockResolvedValueOnce(
			Response.json({ available: true, profiles: true, credential: 'hidden' })
		).mockResolvedValueOnce(
			stream(chunk({ ...event, secret: 'hidden', data: { ...result, tools: ['hidden'] } }) + done)
		);
		expect(await (await GET(req())).json()).toEqual({ available: true });
		expect(send.mock.calls[0][0]).toBe(
			'https://gauzy.example/api/ever-connect/company-consultation?organizationId=' + organizationId
		);
		const response = await POST(req(input));
		expect(check.mock.calls[1][2]).toEqual({ fresh: true });
		expect(response.headers.get('cache-control')).toContain('no-store');
		expect(await response.clone().text()).not.toContain('hidden');
		expect(await readCompanyAnswer(response, requestId)).toEqual(result);
		const [url, options] = send.mock.calls[1];
		expect(url).toBe(
			'https://gauzy.example/api/ai-chat/conversations/' +
				conversationId +
				'/consultations?organizationId=' +
				organizationId
		);
		expect(options).toMatchObject({
			method: 'POST',
			redirect: 'error',
			credentials: 'omit',
			cache: 'no-store',
			headers: {
				'Tenant-Id': 'tenant',
				'Organization-Id': organizationId,
				Authorization: 'Bearer synthetic-member'
			}
		});
		expect(JSON.parse(String(options.body))).toEqual({ requestId, question: 'Which guide?' });
		expect(JSON.stringify(options.headers)).not.toContain('x-expected');
	});

	it('rejects cross-origin calls, revoked identities, stale tabs and tenant-only sessions', async () => {
		expect((await POST(req(input, { origin: 'https://other.example' }))).status).toBe(403);
		check.mockResolvedValueOnce({ user: null, status: 401 });
		expect((await GET(req())).status).toBe(401);
		for (const key of Object.keys(headers)) expect((await POST(req(input, { [key]: 'foreign' }))).status).toBe(403);
		for (const change of [
			{ organizationId: undefined },
			{ user: { id: 'local', tenantId: 'other' } },
			{ access_token: '' }
		]) {
			check.mockResolvedValueOnce({ ...auth, ...change });
			expect((await POST(req(input))).status).toBe(403);
		}
		expect(send).not.toHaveBeenCalled();
	});

	it('rejects standalone settings, history, editor, attachments, voice, caller overrides and resumed events', async () => {
		for (const key of [
			'config',
			'apiKey',
			'messages',
			'history',
			'editor',
			'audio',
			'voice',
			'files',
			'attachments',
			'provider',
			'tool',
			'organizationId',
			'url'
		]) {
			expect((await POST(req({ ...input, [key]: 'marker' }))).status).toBe(400);
		}
		expect((await POST(req({ ...input, conversationId: '../other' }))).status).toBe(400);
		expect((await POST(req(input, { 'last-event-id': 'one' }))).status).toBe(400);
		expect((await POST(req(input, { 'content-type': 'multipart/form-data' }))).status).toBe(415);
		expect(send).not.toHaveBeenCalled();
	});

	it('discards incomplete and mismatched responses without a second request or a diagnostic leak', async () => {
		const responses = [
			stream(chunk(event)),
			stream(chunk(event) + chunk(event) + done),
			stream(chunk({ ...event, id: 'other' }) + done),
			stream(chunk({ ...event, type: 'tool-call' }) + done),
			stream(chunk({ ...event, transient: false }) + done),
			new Response('protected marker', { status: 403 }),
			new Response('protected marker', { status: 302 }),
			Response.json({ answer: 'protected marker' }),
			stream('x'.repeat(98305))
		];
		for (const [i, response] of responses.entries()) {
			send.mockResolvedValueOnce(response);
			const actual = await POST(req(input));
			expect(actual.ok).toBe(false);
			expect(await actual.json()).toEqual({ available: false });
			expect(send).toHaveBeenCalledTimes(i + 1);
		}
	});

	it('round trips the shared browser service through the same-origin routes without importing a transcript', async () => {
		const paths: string[] = [];
		global.fetch = (async (url: string, init: RequestInit) => {
			paths.push(url);
			if (url === '/api/assistant/consultation') {
				const request = new Request('https://app.example' + url, init);
				return init.method === 'POST' ? POST(request) : GET(request);
			}
			return url.includes('conversations') ? stream(chunk(event) + done) : Response.json({ available: true });
		}) as typeof fetch;
		const signal = AbortSignal.timeout(3000);
		expect(await companyConsultations.available(headers, signal)).toBe(true);
		expect(await companyConsultations.ask(headers, signal, input)).toEqual(result);
		expect(paths).toHaveLength(4);
		expect(
			paths.every(
				(path) => path === '/api/assistant/consultation' || path.startsWith('https://gauzy.example/api/')
			)
		).toBe(true);
	});
});
