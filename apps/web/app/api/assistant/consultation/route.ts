import { NextResponse } from 'next/server';
import { parseCompanyQuestion, readCompanyAnswer, readCompanyBody, type CompanyQuestion } from '@ever-teams/services';
import { GAUZY_API_SERVER_URL } from '@/core/constants/config/constants';
import { TAB_TEAM_HEADER } from '@/core/lib/auth/tab-team-header';
import { connectedAssistantEnabled } from '@/core/lib/ai/connected-assistant';
import { takeAiCall, rateLimitedResponse } from '@/core/lib/ai/rate-limit';
import { authenticatedGuard } from '@/core/services/server/guards/authenticated-guard-app';
import { refuseForeignOrigin } from '@/core/services/server/same-origin-request';

export const runtime = 'nodejs';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const noStore = { 'Cache-Control': 'private, no-store, no-transform' };
const refuse = (status: number) => Response.json({ available: false }, { status, headers: noStore });
const limits = { surface: 'company-consultation', perUser: 40, perIp: 80, windowMs: 600000 };

/** No hosted default, redirects, client-chosen base URL or cross-origin credentials. */
function approvedOrigin(): boolean {
	const env = process.env as Record<string, string | undefined>;
	const configured = env['GAUZY_API_SERVER_URL'] || env['NEXT_PUBLIC_GAUZY_API_SERVER_URL'];
	if (!configured || GAUZY_API_SERVER_URL !== configured + '/api') return false;
	const url = new URL(configured);
	const local =
		process.env.NODE_ENV !== 'production' &&
		url.protocol === 'http:' &&
		['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
	return url.origin === configured && (url.protocol === 'https:' || local);
}

// A same-organization switch in a second tab changes only the shared team
// cookie. Check the first tab's membership against Gauzy on both GET and POST.
// Neither team header selects an organization or grants access on its own.
async function activeTabMember(
	teamId: string,
	employeeId: string,
	tenantId: string,
	organizationId: string,
	token: string,
	signal: AbortSignal
): Promise<boolean> {
	const params = new URLSearchParams({ organizationId, tenantId, 'relations[0]': 'members' });
	const response = await fetch(GAUZY_API_SERVER_URL + '/organization-team/' + teamId + '?' + params, {
		method: 'GET',
		signal,
		cache: 'no-store',
		redirect: 'error',
		credentials: 'omit',
		headers: {
			Authorization: 'Bearer ' + token,
			'Tenant-Id': tenantId,
			'Organization-Id': organizationId,
			Accept: 'application/json'
		}
	});
	if (response.status !== 200 || response.redirected) {
		await response.body?.cancel();
		return false;
	}
	const team = JSON.parse(await readCompanyBody(response, 524288));
	return (
		team?.id === teamId &&
		team.tenantId === tenantId &&
		team.organizationId === organizationId &&
		team.isActive === true &&
		team.isArchived !== true &&
		team.deletedAt == null &&
		Array.isArray(team.members) &&
		team.members.some(
			(member: { employeeId?: string; isActive?: boolean; isArchived?: boolean; deletedAt?: string }) =>
				member?.employeeId === employeeId &&
				member.isActive === true &&
				member.isArchived !== true &&
				member.deletedAt == null
		)
	);
}

async function serve(req: Request) {
	if (!connectedAssistantEnabled()) return refuse(404);
	const foreign = refuseForeignOrigin(req);
	if (foreign) return foreign;
	if (!approvedOrigin()) return refuse(503);
	if (req.headers.has('last-event-id') || new URL(req.url).search) return refuse(400);
	const session = await authenticatedGuard(req, new NextResponse(), { fresh: true });
	if (!session.user) return refuse(session.status ?? 401);
	const { user, tenantId, organizationId, teamId, access_token } = session;
	const expectedTeam = req.headers.get('x-expected-team');
	const tabTeam = req.headers.get(TAB_TEAM_HEADER);
	// These expectations can only veto an outdated tab. Authority comes from the live session and Gauzy.
	if (
		!access_token ||
		!user.id ||
		!tenantId ||
		!organizationId ||
		!uuid.test(organizationId) ||
		('tenantId' in user && user.tenantId && user.tenantId !== tenantId) ||
		req.headers.get('x-expected-user') !== user.id ||
		req.headers.get('x-expected-tenant') !== tenantId ||
		req.headers.get('x-expected-organization') !== organizationId ||
		expectedTeam === null ||
		(tabTeam !== null && tabTeam !== expectedTeam)
	)
		return refuse(403);
	const turn = await readTurn(req, user.id);
	if (turn instanceof Response) return turn;
	const signal = AbortSignal.any([req.signal, AbortSignal.timeout(10000)]);
	if (expectedTeam !== (teamId ?? '')) {
		// Held cross-organization sessions already have their own checked tab
		// context. Never recover a refused bearer or a missing team from a header.
		const employeeId = user.employee?.id;
		if (
			req.headers.has('authorization') ||
			!employeeId ||
			!tabTeam ||
			!uuid.test(tabTeam) ||
			!(await activeTabMember(tabTeam, employeeId, tenantId, organizationId, access_token, signal))
		)
			return refuse(403);
	}
	return forwardConsultation({ tenantId, organizationId, access_token }, signal, turn);
}

async function readTurn(req: Request, userId: string): Promise<CompanyQuestion | Response | undefined> {
	let turn: CompanyQuestion | undefined;
	if (req.method === 'POST') {
		if (req.headers.get('content-type')?.split(';')[0] !== 'application/json') return refuse(415);
		try {
			turn = parseCompanyQuestion(JSON.parse(await readCompanyBody(req, 32768)));
		} catch {
			return refuse(400);
		}
		const verdict = takeAiCall(limits, userId, req.headers);
		if (!verdict.allowed) return rateLimitedResponse(verdict);
	}
	return turn;
}

async function forwardConsultation(
	{ tenantId, organizationId, access_token }: { tenantId: string; organizationId: string; access_token: string },
	signal: AbortSignal,
	turn?: CompanyQuestion
) {
	const path = turn
		? '/ai-chat/conversations/' + turn.conversationId + '/consultations'
		: '/ever-connect/company-consultation';
	const response = await fetch(
		GAUZY_API_SERVER_URL + path + '?organizationId=' + encodeURIComponent(organizationId),
		{
			method: turn ? 'POST' : 'GET',
			signal,
			cache: 'no-store',
			redirect: 'error',
			credentials: 'omit',
			headers: {
				Authorization: 'Bearer ' + access_token,
				'Tenant-Id': tenantId,
				'Organization-Id': organizationId,
				'Content-Type': 'application/json',
				Accept: turn ? 'text/event-stream' : 'application/json'
			},
			...(turn ? { body: JSON.stringify({ question: turn.question, requestId: turn.requestId }) } : {})
		}
	);
	if (response.status !== 200 || response.redirected) {
		await response.body?.cancel();
		return refuse([400, 401, 403, 404, 409, 429].includes(response.status) ? response.status : 503);
	}
	if (!turn) {
		const data = JSON.parse(await readCompanyBody(response, 4096));
		return Response.json({ available: data?.available === true }, { headers: noStore });
	}
	// Release exactly the completed part. Upstream headers, partial text and diagnostics never reach the browser.
	const data = await readCompanyAnswer(response, turn.requestId);
	signal.throwIfAborted();
	const part = { id: turn.requestId, type: 'data-consultation', transient: true, data };
	return new Response('data: ' + JSON.stringify(part) + '\n\ndata: [DONE]\n\n', {
		headers: { ...noStore, 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' }
	});
}

export async function GET(req: Request) {
	try {
		return await serve(req);
	} catch {
		return refuse(503);
	}
}
export const POST = GET;
