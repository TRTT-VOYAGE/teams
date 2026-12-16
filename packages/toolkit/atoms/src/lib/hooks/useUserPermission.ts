import { useAtom } from 'jotai';
import { userPermissionsAtom } from '../teams-jotai/atoms/teams-atoms';
import { useEffect } from 'react';
import { toast } from '@ever-teams/toolkit-ui';
import { getMyPermissions } from '@ever-teams/api';
import { IHookResponse, IPermission, IUser } from '@ever-teams/toolkit-types';
import { useKitOptions } from '@components/teams-provider/kit-options';

const useUserPermission = (user: IUser | null, token: string): IHookResponse<IPermission[]> => {
	const [permissions, setPermissions] = useAtom(userPermissionsAtom);
	const { api } = useKitOptions();

	// isCurrent turns false once the user or the token changes (a sign-out among them): the answer of a request sent
	// for the previous account is then dropped, so it cannot bring back permissions the kit cleared.
	const fetchUserPermissions = async (isCurrent: () => boolean): Promise<boolean> => {
		if (!user || !token) return true;

		setPermissions({ data: null, loading: true });

		try {
			const userPermissions = await getMyPermissions(user, token, api);
			if (!isCurrent()) return true;

			if ('message' in userPermissions || 'error' in userPermissions) {
				const errorMessage =
					'message' in userPermissions
						? Array.isArray(userPermissions.message)
							? userPermissions.message.join(', ')
							: userPermissions.message
						: String(userPermissions.error);

				setPermissions({ data: null, loading: false });

				toast({
					description: errorMessage,
					variant: 'destructive'
				});
				return false;
			}

			setPermissions({ data: userPermissions, loading: false });
			return true;
		} catch (error) {
			if (!isCurrent()) return true;
			setPermissions({ data: null, loading: false });
			toast({
				description: error instanceof Error ? error.message : 'An error occurred while fetching permissions',
				variant: 'destructive'
			});
			return false;
		}
	};

	useEffect(() => {
		let current = true;
		let retryable = true;
		// An unavailable lookup is different from a successful empty permission list.
		// Retry only a failed lookup, on recovery or a return to the tab, never concurrently.
		const read = async () => {
			if (!current || !retryable) return;
			retryable = false;
			retryable = !(await fetchUserPermissions(() => current));
		};
		void read();
		if (typeof window !== 'undefined') {
			window.addEventListener('online', read);
			window.addEventListener('focus', read);
		}
		return () => {
			current = false;
			if (typeof window !== 'undefined') {
				window.removeEventListener('online', read);
				window.removeEventListener('focus', read);
			}
		};
	}, [user, token, api]);

	return permissions;
};

export { useUserPermission };
