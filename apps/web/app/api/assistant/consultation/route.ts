import { NextResponse } from 'next/server';
import { parseCompanyQuestion, readCompanyAnswer, readCompanyBody, type CompanyQuestion } from '@ever-teams/services';
import { GAUZY_API_SERVER_URL } from '@/core/constants/config/constants';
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

async function serve(req: Request) {
	if (!connectedAssistantEnabled()) return refuse(404);
	const foreign = refuseForeignOrigin(req);
	if (foreign) return foreign;
	if (!approvedOrigin()) return refuse(503);
	if (req.headers.has('last-event-id') || new URL(req.url).search) return refuse(400);
	const session = await authenticatedGuard(req, new NextResponse(), { fresh: true });
	if (!session.user) return refuse(session.status ?? 401);
	const { user, tenantId, organizationId, teamId, access_token } = session;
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
		(req.headers.has('x-expected-team') && req.headers.get('x-expected-team') !== teamId)
	)
		return refuse(403);
	let turn: CompanyQuestion | undefined;
	if (req.method === 'POST') {
		if (req.headers.get('content-type')?.split(';')[0] !== 'application/json') return refuse(415);
		try {
			turn = parseCompanyQuestion(JSON.parse(await readCompanyBody(req, 32768)));
		} catch {
			return refuse(400);
		}
		const verdict = takeAiCall(limits, user.id, req.headers);
		if (!verdict.allowed) return rateLimitedResponse(verdict);
	}
	const path = turn
		? '/ai-chat/conversations/' + turn.conversationId + '/consultations'
		: '/ever-connect/company-consultation';
	const signal = AbortSignal.any([req.signal, AbortSignal.timeout(10000)]);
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
