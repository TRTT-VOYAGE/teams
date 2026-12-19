'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAtomValue } from 'jotai';
import { companyConsultations, type CompanyAnswer } from '@ever-teams/services';
import { activeTeamIdState, activeWorkspaceIdState, userState } from '@/core/stores';
import { getTenantIdCookie, getOrganizationIdCookie } from '@/core/lib/helpers/cookies';
import { decodeJWT } from '@/core/lib/auth/jwt-utils';
import {
	TAB_SCOPE_CHANGED_EVENT,
	TAB_TEAM_HEADER,
	requestAccessToken,
	tabScope
} from '@/core/lib/auth/tab-organization';

function subscribe(notify: () => void) {
	const events = [TAB_SCOPE_CHANGED_EVENT, 'focus', 'storage', 'pageshow'];
	for (const event of events) window.addEventListener(event, notify);
	// A cookie can be replaced by another signed-in tab without a storage event.
	const timer = window.setInterval(notify, 1000);
	return () => {
		window.clearInterval(timer);
		for (const event of events) window.removeEventListener(event, notify);
	};
}

export interface ConsultationScope {
	tenantId: string;
	organizationId: string;
	userId: string;
	teamId?: string;
	key: string;
}

function identity() {
	const tenantId = getTenantIdCookie();
	const organizationId = getOrganizationIdCookie();
	const token = requestAccessToken();
	if (!tenantId || !organizationId || !token) return '';
	// A tab can lose its owner while the previous account is still in the UI store.
	// Decode only to discard stale UI. The route and Gauzy validate the bearer independently.
	const owner = decodeJWT(token) as (ReturnType<typeof decodeJWT> & { sub?: string }) | null;
	const userId = owner?.id ?? owner?.sub;
	if (
		!owner ||
		!userId ||
		owner.exp <= Date.now() / 1000 ||
		(owner.tenantId && owner.tenantId !== tenantId) ||
		(owner.organizationId && owner.organizationId !== organizationId)
	)
		return '';
	return JSON.stringify([tenantId, organizationId, userId]);
}

export function useConsultationScope(): ConsultationScope | null {
	const user = useAtomValue(userState);
	const workspaceId = useAtomValue(activeWorkspaceIdState);
	const teamId = useAtomValue(activeTeamIdState);
	const snapshot = useSyncExternalStore(subscribe, identity, () => '');
	if (!snapshot || !user?.id) return null;
	const [tenantId, organizationId, ownerId] = JSON.parse(snapshot) as [string, string, string];
	if (ownerId !== user.id || (workspaceId && workspaceId !== tenantId)) return null;
	return {
		tenantId,
		organizationId,
		userId: user.id,
		teamId: teamId || undefined,
		key: JSON.stringify([snapshot, user.id, workspaceId, teamId])
	};
}

function headers(scope: ConsultationScope) {
	if (identity() !== JSON.stringify([scope.tenantId, scope.organizationId, scope.userId]))
		throw new Error('Scope changed');
	const tab = tabScope();
	const values: Record<string, string> = {
		'x-expected-tenant': scope.tenantId,
		'x-expected-organization': scope.organizationId,
		'x-expected-user': scope.userId
	};
	values['x-expected-team'] = scope.teamId ?? '';
	if (tab.held) {
		if (!tab.accessToken || tab.organizationId !== scope.organizationId) throw new Error('Scope changed');
		values.Authorization = 'Bearer ' + tab.accessToken;
		if ((tab.teamId ?? '') !== (scope.teamId ?? '')) throw new Error('Scope changed');
	}
	// The active team belongs to this tab. The shared cookie may name another
	// team in the same organization even when no separate bearer is needed.
	if (scope.teamId) values[TAB_TEAM_HEADER] = scope.teamId;
	return values;
}

// Share only the opaque conversation UUID between the dock and page. No browser history, drafts or replies.
let active: { key: string; id: string } | undefined;
function conversation(key: string) {
	if (active?.key !== key) active = { key, id: crypto.randomUUID() };
	return active.id;
}

export function useConnectedAssistant(scope: ConsultationScope) {
	const [availability, setAvailability] = useState<'checking' | 'available' | 'unavailable'>('checking');
	const [draft, setDraft] = useState('');
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);
	const [answer, setAnswer] = useState<CompanyAnswer | null>(null);
	const request = useRef<AbortController | null>(null);
	const [version, setVersion] = useState(0);
	const { tenantId, organizationId, userId, teamId, key } = scope;

	useEffect(() => {
		const controller = new AbortController();
		const check = async () => {
			try {
				const context = { tenantId, organizationId, userId, teamId, key };
				const result = await companyConsultations.available(
					headers(context),
					AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
				);
				if (!controller.signal.aborted) {
					headers(context);
					setAvailability(result ? 'available' : 'unavailable');
				}
			} catch {
				if (!controller.signal.aborted) setAvailability('unavailable');
			}
		};
		void check();
		return () => {
			controller.abort();
			request.current?.abort();
		};
	}, [tenantId, organizationId, userId, teamId, key, version]);
	useEffect(() => {
		if (!answer) return;
		const timer = window.setTimeout(() => setAnswer(null), 60000);
		return () => window.clearTimeout(timer);
	}, [answer]);

	const stop = useCallback(() => {
		request.current?.abort();
		request.current = null;
		setPending(false);
		setAnswer(null);
		setFailed(false);
	}, []);
	const clear = () => {
		stop();
		setDraft('');
		active = undefined;
		setAvailability('checking');
		setVersion((value) => value + 1);
	};

	const ask = async () => {
		if (!draft.trim() || request.current || availability !== 'available') return;
		const controller = new AbortController();
		request.current = controller;
		setPending(true);
		setFailed(false);
		setAnswer(null);
		try {
			const conversationId = conversation(key);
			const result = await companyConsultations.ask(
				headers(scope),
				AbortSignal.any([controller.signal, AbortSignal.timeout(13000)]),
				{
					question: draft.trim(),
					conversationId,
					requestId: crypto.randomUUID()
				}
			);
			if (controller.signal.aborted || active?.id !== conversationId || active.key !== key) return;
			headers(scope);
			setAnswer(result);
			setDraft('');
		} catch {
			if (!controller.signal.aborted) setFailed(true);
		} finally {
			if (request.current === controller) {
				request.current = null;
				setPending(false);
			}
		}
	};
	return { availability, draft, setDraft, answer, failed, pending, ask, stop, clear };
}
