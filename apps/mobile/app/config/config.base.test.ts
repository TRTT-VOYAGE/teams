import { legalLinksFrom } from './config.base';

describe('the Terms and privacy links of the branding', () => {
	it("are Ever's until the deployment sets its own", () => {
		expect(legalLinksFrom({ termsLink: '', privacyPolicyLink: undefined })).toEqual({
			termsLink: 'https://ever.team/tos',
			privacyPolicyLink: 'https://ever.team/privacy'
		});
	});

	it('are the ones the deployment sets', () => {
		const settings = {
			termsLink: 'https://example.com/terms',
			privacyPolicyLink: 'https://example.com/privacy'
		};

		expect(legalLinksFrom(settings)).toEqual(settings);
	});

	it('are turned off by the value none', () => {
		expect(legalLinksFrom({ termsLink: 'none', privacyPolicyLink: ' None ' })).toEqual({
			termsLink: '',
			privacyPolicyLink: ''
		});
	});

	it('are read from TERMS_LINK and PRIVACY_POLICY_LINK', () => {
		const env = process.env;
		try {
			process.env = {
				...env,
				TERMS_LINK: 'https://tenant.example/terms',
				PRIVACY_POLICY_LINK: 'https://tenant.example/privacy'
			};
			jest.isolateModules(() => {
				const config = jest.requireActual<typeof import('./config.base')>('./config.base').default;
				expect(config.branding).toMatchObject({
					termsLink: 'https://tenant.example/terms',
					privacyPolicyLink: 'https://tenant.example/privacy'
				});
			});
		} finally {
			process.env = env;
		}
	});
});
