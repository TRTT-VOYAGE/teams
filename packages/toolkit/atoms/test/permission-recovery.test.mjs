import { test, after, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { bundleKit, kitSources } from './bundle-kit.mjs';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const user = { id: 'one' };
let bundle;
let root;

before(async () => {
	const standIns = {
		jotai: 'export const useAtom = () => [null, value => globalThis.writes.push(value)];',
		atoms: 'export const userPermissionsAtom = {};',
		options: "export const useKitOptions = () => ({ api: 'local' });",
		'@ever-teams/toolkit-ui': 'export const toast = () => {};',
		'@ever-teams/api': 'export const getMyPermissions = (user, token) => globalThis.read(token);'
	};
	bundle = await bundleKit({
		name: 'permission-recovery',
		entry: `export { useUserPermission } from '${kitSources}/hooks/useUserPermission.ts';`,
		standIns,
		standInOf(path) {
			if (path.endsWith('teams-jotai/atoms/teams-atoms')) return 'atoms';
			if (path.endsWith('teams-provider/kit-options')) return 'options';
			return Object.hasOwn(standIns, path) ? path : undefined;
		}
	});
});

afterEach(async () => {
	await act(async () => root?.unmount());
	root = undefined;
	delete globalThis.read;
	delete globalThis.writes;
});

after(() => {
	bundle?.remove();
	dom.window.close();
});

function Probe({ token }) {
	bundle.bundled.useUserPermission(user, token);
	return null;
}

async function render(token) {
	if (!root) {
		root = createRoot(document.createElement('div'));
		globalThis.writes = [];
	}
	await act(async () => root.render(React.createElement(Probe, { token })));
}

function recover() {
	window.dispatchEvent(new window.Event('online'));
	window.dispatchEvent(new window.Event('focus'));
}

test('recovery retries a failed read once and stops after a successful empty result', async () => {
	let reads = 0;
	globalThis.read = async () => (++reads === 1 ? { error: 'offline' } : []);
	await render('first');
	assert.deepEqual(globalThis.writes.at(-1), { data: null, loading: false });
	await act(async () => recover());
	assert.deepEqual(globalThis.writes.at(-1), { data: [], loading: false });
	await act(async () => recover());
	assert.equal(reads, 2);
});

test('a late answer for the previous account cannot change the current permissions', async () => {
	let finish;
	const pending = new Promise((resolve) => {
		finish = resolve;
	});
	globalThis.read = (token) => (token === 'old' ? pending : Promise.resolve([]));
	await render('old');
	await render('new');
	assert.deepEqual(globalThis.writes.at(-1), { data: [], loading: false });
	const count = globalThis.writes.length;
	await act(async () => finish([{ permission: 'old' }]));
	assert.equal(globalThis.writes.length, count);
});
