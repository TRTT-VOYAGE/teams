'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/core/components/duplicated-components/_button';
import { ArrowUp, Stop } from '@/core/components/icons';
import { useConnectedAssistant, useConsultationScope, type ConsultationScope } from '../hooks/use-connected-assistant';

/** A different component tree keeps personal settings, local history and file or speech controls out of this mode. */
export function ConnectedAssistant() {
	const scope = useConsultationScope();
	const t = useTranslations();
	if (!scope)
		return (
			<p role="status" className="p-5 text-sm text-muted-foreground">
				{t('chatView.COMPANY_UNAVAILABLE')}
			</p>
		);
	return <ScopedAssistant key={scope.key} scope={scope} />;
}

function ScopedAssistant({ scope }: Readonly<{ scope: ConsultationScope }>) {
	const t = useTranslations();
	const { availability, draft, setDraft, answer, failed, pending, ask, stop, clear } = useConnectedAssistant(scope);
	const busyLabel = t('chatView.THINKING');
	const unavailable = t('chatView.COMPANY_UNAVAILABLE');
	return (
		<section
			data-sentry-mask=""
			aria-label={t('chatView.COMPANY_TITLE')}
			className="mx-auto flex min-h-0 w-full max-w-[720px] flex-1 flex-col gap-4 px-4 py-5"
		>
			<div className="flex items-center justify-between gap-3">
				<h2 className="text-sm font-semibold">{t('chatView.COMPANY_TITLE')}</h2>
				<Button type="button" variant="ghost" size="sm" onClick={clear}>
					{t('chatView.NEW_CHAT')}
				</Button>
			</div>
			<p className="text-sm leading-relaxed text-muted-foreground">{t('chatView.COMPANY_SCOPE')}</p>
			<div
				role="status"
				aria-live="polite"
				className="min-h-0 flex-1 overflow-y-auto break-words text-sm leading-relaxed"
			>
				{(availability === 'checking' || pending) && busyLabel}
				{(availability === 'unavailable' || failed) && unavailable}
				{answer && (
					<>
						<p dir="auto" className="whitespace-pre-wrap">
							{answer.answer ?? t('chatView.COMPANY_EMPTY')}
						</p>
						{answer.evidence.length > 0 && (
							<ul className="mt-4 space-y-1 border-t border-border pt-3 text-xs text-muted-foreground">
								{answer.evidence.map(({ source, recordId, observedAt }, index) => (
									<li key={index}>
										<bdi>{source}</bdi> · <bdi>{recordId}</bdi> ·{' '}
										<bdi>{new Date(observedAt * 1000).toLocaleDateString()}</bdi>
									</li>
								))}
							</ul>
						)}
					</>
				)}
			</div>
			{availability === 'available' && (
				<form
					className="flex items-end gap-2 rounded-2xl border border-border p-3 focus-within:ring-2 focus-within:ring-primary"
					onSubmit={(event) => {
						event.preventDefault();
						void ask();
					}}
				>
					<textarea
						rows={2}
						className="min-w-0 flex-1 resize-none bg-transparent px-1 py-2 text-sm outline-none"
						maxLength={4000}
						autoComplete="off"
						disabled={pending}
						value={draft}
						aria-label={t('chatView.COMPOSER_LABEL')}
						placeholder={t('chatView.ASK_PLACEHOLDER')}
						onChange={(event) => setDraft(event.currentTarget.value)}
						onDrop={(event) => event.preventDefault()}
						onPaste={(event) => {
							if (event.clipboardData.files.length) event.preventDefault();
						}}
						onKeyDown={(event) => {
							if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
								event.preventDefault();
								void ask();
							}
						}}
					/>
					{pending ? (
						<Button
							type="button"
							size="icon"
							className="rounded-full"
							onClick={stop}
							aria-label={t('chatView.STOP')}
						>
							<Stop className="size-4" />
						</Button>
					) : (
						<Button
							type="submit"
							size="icon"
							className="rounded-full"
							disabled={!draft.trim()}
							aria-label={t('chatView.SEND')}
						>
							<ArrowUp className="size-4" />
						</Button>
					)}
				</form>
			)}
		</section>
	);
}
