/** The authenticated web app is the only destination. No provider, token exchange or transcript transport. */
export interface CompanyQuestion {
	conversationId: string;
	requestId: string;
	question: string;
}

export interface CompanyAnswer {
	answer: string | null;
	evidence: { source: string; recordId: string; observedAt: number }[];
}

const endpoint = '/api/assistant/consultation';
const reference = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,159}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function parseCompanyQuestion(value: unknown): CompanyQuestion {
	const input = value as CompanyQuestion;
	if (
		!input ||
		Object.keys(input).some((k) => !['conversationId', 'question', 'requestId'].includes(k)) ||
		typeof input.conversationId !== 'string' ||
		!uuid.test(input.conversationId) ||
		typeof input.requestId !== 'string' ||
		!uuid.test(input.requestId) ||
		typeof input.question !== 'string' ||
		!input.question.trim() ||
		input.question.length > 4000
	)
		throw new Error('Invalid question');
	return { conversationId: input.conversationId, requestId: input.requestId, question: input.question.trim() };
}

export async function readCompanyBody(message: Pick<Response, 'body'>, maxBytes: number): Promise<string> {
	if (!message.body) throw new Error('Missing body');
	const reader = message.body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let text = '';
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) throw new Error('Body too large');
			text += decoder.decode(value, { stream: true });
		}
		return text + decoder.decode();
	} finally {
		await reader.cancel();
	}
}

/** Wait for the terminal marker. Partial, resumed, replayed and tool-bearing responses are never rendered. */
export async function readCompanyAnswer(response: Response, requestId: string): Promise<CompanyAnswer> {
	if (
		response.status !== 200 ||
		response.redirected ||
		response.headers.get('content-type')?.split(';')[0] !== 'text/event-stream'
	)
		throw new Error('Unavailable');
	const text = await readCompanyBody(response, 98304);
	const match = /^data: ([^\n\r]+)\r?\n\r?\ndata: \[DONE\]\r?\n\r?\n$/.exec(text);
	if (!match) throw new Error('Incomplete stream');
	const part = JSON.parse(match[1]);
	if (part.type !== 'data-consultation' || part.transient !== true || part.id !== requestId)
		throw new Error('Unexpected event');
	const { answer, evidence } = part.data;
	if (
		!Array.isArray(evidence) ||
		evidence.length > 50 ||
		(evidence.length === 0
			? answer !== null
			: typeof answer !== 'string' || !answer.trim() || answer.length > 16000)
	)
		throw new Error('Invalid evidence');
	return {
		answer,
		evidence: evidence.map(({ source, recordId, observedAt }) => {
			if (
				typeof source !== 'string' ||
				!reference.test(source) ||
				typeof recordId !== 'string' ||
				!reference.test(recordId) ||
				!Number.isSafeInteger(observedAt) ||
				observedAt <= 0 ||
				observedAt > Math.floor(Date.now() / 1000) + 60
			)
				throw new Error('Invalid reference');
			return { source, recordId, observedAt };
		}),
	};
}

function request(headers: Record<string, string>, signal: AbortSignal, question?: CompanyQuestion) {
	return fetch(endpoint, {
		method: question ? 'POST' : 'GET',
		credentials: 'same-origin',
		cache: 'no-store',
		redirect: 'error',
		signal,
		headers: {
			...headers,
			Accept: question ? 'text/event-stream' : 'application/json',
			'Content-Type': 'application/json',
		},
		...(question ? { body: JSON.stringify(parseCompanyQuestion(question)) } : {}),
	});
}

export const companyConsultations = {
	async available(headers: Record<string, string>, signal: AbortSignal): Promise<boolean> {
		const response = await request(headers, signal);
		return (
			response.ok && !response.redirected && JSON.parse(await readCompanyBody(response, 1024)).available === true
		);
	},
	async ask(headers: Record<string, string>, signal: AbortSignal, question: CompanyQuestion): Promise<CompanyAnswer> {
		return readCompanyAnswer(await request(headers, signal, question), question.requestId);
	},
};
