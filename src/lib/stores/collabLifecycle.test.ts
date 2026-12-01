import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { get } from 'svelte/store';
import {
	findReadyRuntimePair,
	runtimeConfirmationSatisfied,
	type RuntimeSlotSnapshot
} from './collabRuntime';

const model = 'Llama-3.2-3B-Instruct';
const other = 'BERT-Base-Uncased';
const rawModel = 'DeepSeek-R1-Distill-Llama-8B';
const catalog = [model, other, rawModel].map((name) => ({
	model_type: name,
	runtime_model_type: name,
	architecture: name === other ? 'bert' : 'llama',
	capabilities: [name === other ? 'embeddings' : 'generation']
}));
const task = (id = 'task-ready', status = 'completed') => ({
	task_id: id,
	status,
	phase: status === 'completed' ? 'completed' : 'loading',
	phase_progress: 100,
	overall_progress: 100,
	message: '模型已就绪'
});
const strategy = (name = model, id = 'task-ready') => ({
	task_id: id,
	model_type: name,
	decision: {
		layer_partitions: [
			{
				layer_id: 0,
				head_assignments: [0, 1],
				ffn_assignment: 1,
				edge_head_count: 1,
				cloud_head_count: 1
			}
		]
	}
});
const slot = (role: string, changes = {}): RuntimeSlotSnapshot => ({
	slot_id: role,
	role,
	owner_session_id: 'session',
	owner_binding_id: 'binding',
	task_id: 'task-ready',
	model_type: model,
	process_state: 'running',
	model_state: 'ready',
	slot_state: 'bound',
	active_request_count: 0,
	integrity_status: 'healthy',
	confirmation_status: 'passed',
	...changes
});
const pair = (changes = {}) => [slot('edge', changes), slot('cloud', changes)];
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
let slots: RuntimeSlotSnapshot[];
let storage: Map<string, string>;
let confirmSwitch: Mock<[], boolean>;
let fetchMock: Mock<[url: string], Promise<Response>>;
let module: typeof import('./collab');

beforeEach(async () => {
	vi.resetModules();
	vi.doUnmock('./collabPreparationLock');
	vi.stubEnv('VITE_USE_MOCK_CLOUD_API', 'false');
	slots = pair();
	storage = new Map([
		['token', 'test-token'],
		['edge_session_id', 'session']
	]);
	confirmSwitch = vi.fn(() => false);
	vi.stubGlobal('window', {
		location: { protocol: 'http:', hostname: '10.144.144.5' },
		navigator: {
			locks: { request: async (_: string, _options: unknown, cb: any) => cb({ name: 'test-lock' }) }
		},
		localStorage: {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => storage.set(key, value),
			removeItem: (key: string) => storage.delete(key)
		},
		confirm: confirmSwitch,
		setInterval,
		clearInterval,
		setTimeout,
		clearTimeout
	});
	fetchMock = vi.fn(async (url: string) => {
		if (url.endsWith('/schedule/models')) return json(catalog);
		if (url.endsWith('/session/init')) return json({ session_id: 'session' });
		if (url.endsWith('/runtime/slots')) return json(slots);
		if (url.endsWith('/schedule/trigger')) return json(task('task-new', 'accepted'), 202);
		if (url.endsWith('/strategy'))
			return json(strategy(model, url.includes('task-new') ? 'task-new' : 'task-ready'));
		if (url.includes('/tasks/'))
			return json(task(url.includes('task-new') ? 'task-new' : 'task-ready'));
		throw new Error(`Unexpected request ${url}`);
	});
	vi.stubGlobal('fetch', fetchMock);
	module = await import('./collab');
});
afterEach(() => {
	module?.resetCollabState();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});
const triggers = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/schedule/trigger'));

it('clears readiness after release confirmation and keeps the session', async () => {
	await module.startRealCollabPreparation(model);
	fetchMock.mockResolvedValueOnce(json({ task_id: 'task-ready', status: 'released' }));
	await module.releaseCollabModel();
	expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining('/tasks/task-ready/release'), expect.objectContaining({
		method: 'POST',
		headers: { Authorization: 'Bearer test-token', 'Session-Id': 'session' }
	}));
	expect(get(module.collabState).phase).toBe('idle');
	expect(storage.get('edge_session_id')).toBe('session');
	expect(get(module.collabModelReleasing)).toBe(false);
});

it('keeps the current task available for retry after a release error', async () => {
	await module.startRealCollabPreparation(model);
	fetchMock.mockResolvedValueOnce(json({ detail: '仍有推理请求' }, 409));
	await expect(module.releaseCollabModel()).rejects.toThrow('仍有推理请求');
	expect(get(module.collabState).taskId).toBe('task-ready');
	expect(get(module.collabModelReleasing)).toBe(false);
	fetchMock.mockResolvedValueOnce(json({ task_id: 'task-ready', status: 'already_released' }));
	await module.releaseCollabModel();
	expect(get(module.collabState).phase).toBe('idle');
});

it('restores the manual retry control for a partially released allocation', async () => {
	slots = [
		slot('edge', { model_state: 'empty', last_error: 'manual_release_incomplete' }),
		slot('cloud', { last_error: 'manual_release_incomplete' })
	];
	await module.restoreCollabRuntime();
	expect(get(module.collabReleaseRetryTaskId)).toBe('task-ready');
	fetchMock.mockResolvedValueOnce(json({ task_id: 'task-ready', status: 'released' }));
	await module.releaseCollabModel();
	expect(get(module.collabReleaseRetryTaskId)).toBeNull();
});

describe('runtime identity and model lifecycle', () => {
	it('requires both healthy, matching slots owned by this session', () => {
		expect(findReadyRuntimePair(pair(), 'session')).not.toBeNull();
		expect(findReadyRuntimePair(pair(), 'another-user')).toBeNull();
		for (const change of [
			{ owner_binding_id: 'other' },
			{ task_id: 'stale' },
			{ model_type: other },
			{ model_state: 'loading' },
			{ confirmation_status: 'none' },
			{ slot_state: 'retained' }
		]) {
			expect(findReadyRuntimePair([slot('edge'), slot('cloud', change)], 'session')).toBeNull();
		}
	});
	it('reuses actual ready slots on repeated requests and after a UI reset', async () => {
		await module.startRealCollabPreparation(model);
		await module.startRealCollabPreparation(model);
		module.resetCollabState();
		await module.startRealCollabPreparation(model);
		expect(triggers()).toHaveLength(0);
		expect(confirmSwitch).not.toHaveBeenCalled();
		expect(get(module.collabState).phase).toBe('ready');
	});
	it('does not unload a same-model allocation even while it is generating', async () => {
		slots = pair({ active_request_count: 1 });
		await module.startRealCollabPreparation(model);
		expect(triggers()).toHaveLength(0);
	});
	it('blocks a model switch during active inference without corrupting the ready state', async () => {
		await module.startRealCollabPreparation(model);
		slots = pair({ active_request_count: 1 });
		await expect(module.startRealCollabPreparation(other)).rejects.toThrow('推理请求');
		expect(get(module.collabState).phase).toBe('ready');
		expect(triggers()).toHaveLength(0);
		expect(confirmSwitch).not.toHaveBeenCalled();
	});
	it('cancels a different-model selection without dispatch or loss of the original state', async () => {
		await module.startRealCollabPreparation(model);
		await expect(module.startRealCollabPreparation(other)).rejects.toThrow('已取消');
		expect(confirmSwitch).toHaveBeenCalledOnce();
		expect(get(module.collabState).split.modelType).toBe(model);
		expect(triggers()).toHaveLength(0);
	});
	it('only dispatches once after the user confirms the model change', async () => {
		confirmSwitch.mockReturnValue(true);
		fetchMock.mockImplementation(async (url: string) => {
			if (url.endsWith('/schedule/models')) return json(catalog);
			if (url.endsWith('/session/init')) return json({ session_id: 'session' });
			if (url.endsWith('/runtime/slots')) return json(slots);
			if (url.endsWith('/schedule/trigger')) return json(task('task-new', 'accepted'), 202);
			if (url.endsWith('/strategy')) return json(strategy(other, 'task-new'));
			return json(task('task-new'));
		});
		await module.startRealCollabPreparation(other);
		expect(triggers()).toHaveLength(1);
		expect(get(module.collabState).split.modelType).toBe(other);
	});
	it('does not trust a cached completed task after its weights were released', async () => {
		await module.startRealCollabPreparation(model);
		slots = [];
		await module.startRealCollabPreparation(model);
		expect(triggers()).toHaveLength(1);
	});
	it('fails closed on an unavailable resource check without submitting a new task', async () => {
		fetchMock.mockImplementation(async () => {
			throw new Error('network unavailable');
		});
		await expect(module.startRealCollabPreparation(model)).rejects.toThrow('network unavailable');
		expect(triggers()).toHaveLength(0);
	});
	it('shares same-model preparation and rejects competing model requests', async () => {
		let release!: (value: Response) => void;
		fetchMock.mockImplementationOnce(
			() =>
				new Promise<Response>((resolve) => {
					release = resolve;
				})
		);
		const first = module.startRealCollabPreparation(model);
		const same = module.startRealCollabPreparation(model);
		await expect(module.startRealCollabPreparation(other)).rejects.toThrow('正在准备');
		release(json(catalog));
		await Promise.all([first, same]);
		expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/session/init'))).toHaveLength(1);
	});
	it('ignores an old response after reset instead of resurrecting its session', async () => {
		module.scheduleModelCatalog.set(catalog as any);
		let release!: (value: Response) => void;
		fetchMock.mockImplementationOnce(
			() =>
				new Promise<Response>((resolve) => {
					release = resolve;
				})
		);
		const pending = module.startRealCollabPreparation(model);
		await vi.waitFor(() => expect(release).toBeTypeOf('function'));
		module.clearSession();
		module.resetCollabState();
		release(json({ session_id: 'old-session' }));
		await expect(pending).rejects.toThrow('取代');
		expect(storage.get('edge_session_id')).toBeUndefined();
		expect(get(module.collabState).enabled).toBe(false);
		expect(triggers()).toHaveLength(0);
	});
	it('does not submit when another tab holds the preparation lock', async () => {
		(window.navigator as any).locks = {
			request: async (_: string, _options: unknown, cb: any) => cb(null)
		};
		await expect(module.startRealCollabPreparation(model)).rejects.toThrow('另一页面');
		expect(fetchMock).not.toHaveBeenCalled();
	});
	it('invalidates a ready display after the actual allocation was released', async () => {
		await module.startRealCollabPreparation(model);
		slots = [];
		await module.restoreCollabRuntime();
		expect(get(module.collabState).enabled).toBe(false);
		expect(triggers()).toHaveLength(0);
	});
	it('fails a forbidden strategy immediately without declaring readiness or retrying the task', async () => {
		slots = [];
		const original = fetchMock.getMockImplementation()!;
		fetchMock.mockImplementation(async (url) =>
			url.endsWith('/strategy') ? json({ detail: 'forbidden' }, 403) : original(url)
		);
		await expect(module.startRealCollabPreparation(model)).rejects.toThrow('forbidden');
		expect(get(module.collabState).phase).toBe('failed');
		expect(triggers()).toHaveLength(1);
	});
	it('bounds repeated strategy failures even when task status keeps succeeding', async () => {
		vi.useFakeTimers();
		slots = [];
		const original = fetchMock.getMockImplementation()!;
		fetchMock.mockImplementation(async (url) =>
			url.endsWith('/strategy') ? json({ detail: 'unavailable' }, 503) : original(url)
		);
		const result = expect(module.startRealCollabPreparation(model)).rejects.toThrow('连续 12 次');
		await vi.advanceTimersByTimeAsync(90000);
		await result;
		expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/strategy'))).toHaveLength(12);
		expect(triggers()).toHaveLength(1);
	});
	it('does not let an old trigger 401 erase a newly prepared session', async () => {
		slots = [];
		let release!: (response: Response) => void;
		const original = fetchMock.getMockImplementation()!;
		fetchMock.mockImplementation(async (url) =>
			url.endsWith('/schedule/trigger')
				? new Promise<Response>((resolve) => {
						release = resolve;
					})
				: original(url)
		);
		const old = module.startRealCollabPreparation(model);
		await vi.waitFor(() => expect(release).toBeTypeOf('function'));
		module.resetCollabState();
		storage.set('edge_session_id', 'new-session');
		slots = pair({ owner_session_id: 'new-session' });
		fetchMock.mockImplementation(async (url) =>
			url.endsWith('/session/init') ? json({ session_id: 'new-session' }) : original(url)
		);
		await module.startRealCollabPreparation(model);
		release(json({ detail: 'old token' }, 401));
		await expect(old).rejects.toThrow('取代');
		expect(storage.get('edge_session_id')).toBe('new-session');
		expect(get(module.collabState).phase).toBe('ready');
	});
	it('ignores a heartbeat response belonging to a previous session', async () => {
		let release!: (response: Response) => void;
		fetchMock.mockImplementationOnce(
			() =>
				new Promise<Response>((resolve) => {
					release = resolve;
				})
		);
		const heartbeat = module.heartbeatSession();
		storage.set('edge_session_id', 'new-session');
		module.resetCollabState();
		release(json({ detail: 'expired' }, 409));
		expect(await heartbeat).toBe(false);
		expect(storage.get('edge_session_id')).toBe('new-session');
	});
	it('rejects historical task completion after losing the cross-tab preparation lease', async () => {
		vi.resetModules();
		let ownershipChecks = 0;
		vi.doMock('./collabPreparationLock', () => ({
			withPreparationLock: async (work: (check: () => Promise<void>) => Promise<unknown>) =>
				work(async () => {
					if (++ownershipChecks > 1) throw new Error('准备锁已失效');
				})
		}));
		module = await import('./collab');
		slots = [];
		await expect(module.startRealCollabPreparation(model)).rejects.toThrow('准备锁已失效');
		expect(ownershipChecks).toBe(2);
		expect(get(module.collabState).phase).toBe('failed');
		expect(triggers()).toHaveLength(1);
	});
	it('only accepts pending confirmation when the actual task strategy declares standard weights', () => {
		const snapshot = [
			slot('edge', { model_type: rawModel }),
			slot('cloud', { model_type: rawModel, confirmation_status: 'pending' })
		];
		expect(findReadyRuntimePair(snapshot, 'session')).toBeNull();
		const candidate = findReadyRuntimePair(snapshot, 'session', {
			allowPendingConfirmation: true
		})!;
		expect(candidate).not.toBeNull();
		expect(runtimeConfirmationSatisfied(candidate, { deployment_mode: 'standard' })).toBe(true);
		expect(runtimeConfirmationSatisfied(candidate, { deployment_mode: 'encrypted' })).toBe(false);
		expect(runtimeConfirmationSatisfied(candidate, {})).toBe(false);
		expect(
			findReadyRuntimePair(
				[snapshot[0], { ...snapshot[1], confirmation_status: 'failed' }],
				'session',
				{ allowPendingConfirmation: true }
			)
		).toBeNull();
	});
	it('reuses completed ordinary 8B weights without dispatching even if crypto confirmation was skipped', async () => {
		slots = [
			slot('edge', { model_type: rawModel }),
			slot('cloud', { model_type: rawModel, confirmation_status: 'pending' })
		];
		const original = fetchMock.getMockImplementation()!;
		fetchMock.mockImplementation(async (url) =>
			url.endsWith('/strategy')
				? json({
						...strategy(rawModel),
						decision: { ...strategy(rawModel).decision, deployment_mode: 'standard' }
					})
				: original(url)
		);
		await module.startRealCollabPreparation(rawModel);
		module.resetCollabState();
		await module.restoreCollabRuntime();
		expect(get(module.collabState).phase).toBe('ready');
		expect(get(module.collabState).split.modelType).toBe(rawModel);
		await module.startRealCollabPreparation(rawModel);
		expect(get(module.collabState).phase).toBe('ready');
		expect(get(module.collabState).split.modelType).toBe(rawModel);
		expect(triggers()).toHaveLength(0);
	});
	it('does not reuse an unconfirmed encrypted or unspecified deployment', async () => {
		slots = [slot('edge'), slot('cloud', { confirmation_status: 'pending' })];
		await expect(module.startRealCollabPreparation(model)).rejects.toThrow('完整性确认');
		expect(triggers()).toHaveLength(0);
		expect(get(module.collabState).phase).not.toBe('ready');
	});
});
