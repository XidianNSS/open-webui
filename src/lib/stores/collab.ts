import { get, writable } from 'svelte/store';
import {
	findIncompleteReleaseTaskId,
	findReadyRuntimePair,
	runtimeConfirmationSatisfied,
	type RuntimeSlotSnapshot
} from './collabRuntime';
import { withPreparationLock } from './collabPreparationLock';

export type CollabPhase =
	| 'idle'
	| 'planning'
	| 'edge_loading'
	| 'cloud_loading'
	| 'handshaking'
	| 'ready'
	| 'failed';

export type BackendTaskStatus =
	| 'idle'
	| 'accepted'
	| 'rejected'
	| 'running'
	| 'completed'
	| 'failed';
export type BackendTaskPhase = 'idle' | 'strategy' | 'loading' | 'completed';

export interface BackendTask {
	task_id: string;
	status: Exclude<BackendTaskStatus, 'idle'>;
	phase: Exclude<BackendTaskPhase, 'idle'>;
	phase_progress: number;
	overall_progress: number;
	message: string;
	edge_progress?: number;
	cloud_progress?: number;
	edge_strategy_progress?: number;
	edge_integrity_progress?: number;
	edge_runtime_load_progress?: number;
	cloud_strategy_progress?: number;
	cloud_integrity_progress?: number;
	cloud_runtime_load_progress?: number;
	edge_status?: string;
	cloud_status?: string;
	edge_message?: string;
	cloud_message?: string;
	queue_status?: string;
	queue_position?: number | null;
	runtime_binding_id?: string | null;
	edge_slot_id?: string | null;
	cloud_slot_id?: string | null;
	allocated_cloud_slot_id?: string | null;
	error_detail?: string | null;
	created_at?: string;
	updated_at?: string;
}

export interface StrategyLayerPartition {
	layer_id: number;
	head_assignments: number[];
	ffn_assignment: number;
	edge_head_count: number;
	cloud_head_count: number;
}

export interface TaskStrategyDecision {
	deployment_mode?: string | null;
	edge_head_count_total?: number;
	cloud_head_count_total?: number;
	layer_partitions?: StrategyLayerPartition[];
}

export interface TaskStrategyResponse {
	task_id: string;
	model_type: string;
	decision: TaskStrategyDecision;
}

export interface CloudDeviceInfo {
	id: string;
	name: string;
	type: string;
	ip: string;
}

export interface SessionInitResponse {
	session_id: string;
	openwebui_user_id?: string;
	openwebui_username?: string;
	openwebui_role?: string;
	edge_device?: CloudDeviceInfo;
	cloud_device?: CloudDeviceInfo;
	message?: string;
}

export interface ScheduleModelCatalogEntry {
	model_type: string;
	runtime_model_type: string;
	architecture: string;
	capability: string;
	capabilities: string[];
	deployment_mode: string;
	strategy_kind: string;
}

export interface RuntimeModelLike {
	id?: string;
}

export interface CollabNodeState {
	name: string;
	device: string;
	progress: number;
	status: string;
	strategyProgress: number;
	integrityProgress: number;
	runtimeLoadProgress: number;
	startLayer: number;
	endLayer: number;
}

export interface CollabState {
	enabled: boolean;
	mode: 'single' | 'edge_cloud';
	ribbonExpanded: boolean;
	ribbonManuallyCollapsed: boolean;
	phase: CollabPhase;
	overallProgress: number;

	token: string | null;
	sessionId: string | null;
	taskId: string | null;
	backendStatus: BackendTaskStatus;
	backendPhase: BackendTaskPhase;
	message: string;
	queueStatus: string | null;
	queuePosition: number | null;
	runtimeBindingId: string | null;
	edgeSlotId: string | null;
	cloudSlotId: string | null;

	edge: CollabNodeState;
	cloud: CollabNodeState;

	split: {
		cutLayer: number;
		strategy: string;
		totalLayers: number;
		edgePercent: number;
		cloudPercent: number;
		edgeRange: string;
		cloudRange: string;
		currentLayer: number;

		edgeHeadCountTotal?: number;
		cloudHeadCountTotal?: number;
		totalHeadCount?: number;
		modelType?: string;
		layerPartitions?: StrategyLayerPartition[];
	};

	network: {
		rttMs: number;
		bandwidthMbps: number;
		status: 'disconnected' | 'connecting' | 'connected';
	};

	error: string | null;
}

type MockFailStage = 'none' | 'login' | 'session_init' | 'trigger' | 'strategy' | 'loading';

const isBrowser = typeof window !== 'undefined';

const normalizeModelKey = (value: string | null | undefined) => (value ?? '').trim().toLowerCase();

export const findScheduleModelEntry = (
	catalog: ScheduleModelCatalogEntry[],
	modelId: string
): ScheduleModelCatalogEntry | null => {
	const key = normalizeModelKey(modelId);
	if (!key) return null;

	return (
		catalog.find(
			(entry) =>
				normalizeModelKey(entry.model_type) === key ||
				normalizeModelKey(entry.runtime_model_type) === key
		) ?? null
	);
};

export const modelSupportsCapability = (
	entry: ScheduleModelCatalogEntry | null | undefined,
	capability: string
) => Boolean(entry?.capabilities?.includes(capability));

export const filterRuntimeModelsByCapability = <T extends RuntimeModelLike>(
	models: T[],
	catalog: ScheduleModelCatalogEntry[],
	capability: string
): T[] =>
	models.filter((model) =>
		modelSupportsCapability(findScheduleModelEntry(catalog, model.id ?? ''), capability)
	);

const isIpv4 = (value: string) => {
	return /^(25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d{2}|[1-9]?\d)){3}$/.test(
		value
	);
};

const getRuntimeHostname = () => {
	if (!isBrowser) return null;
	return window.location.hostname?.trim() || null;
};

const resolveEdgeDeviceIp = () => {
	const runtimeHost = getRuntimeHostname();
	if (runtimeHost && isIpv4(runtimeHost) && runtimeHost !== '127.0.0.1') {
		return runtimeHost;
	}

	return (import.meta.env.VITE_EDGE_DEVICE_IP ?? '').trim();
};

const resolveApiBase = () => {
	const envBase = (import.meta.env.VITE_CLOUD_API_BASE ?? '').trim();
	if (envBase) {
		const normalized = envBase.replace(/\/+$/, '');
		return normalized.endsWith('/api/v1') ? normalized : `${normalized}/api/v1`;
	}

	if (!isBrowser) {
		return 'http://127.0.0.1:8010/api/v1';
	}

	const { protocol, hostname } = window.location;
	const base = `${protocol}//${hostname}:8010`;
	return base.endsWith('/api/v1') ? base : `${base}/api/v1`;
};

const API_BASE = resolveApiBase();

const USE_MOCK_CLOUD_API = (import.meta.env.VITE_USE_MOCK_CLOUD_API ?? 'true') === 'true';
const MOCK_FAIL_STAGE = (import.meta.env.VITE_MOCK_CLOUD_FAIL_STAGE ?? 'none') as MockFailStage;

// console.log('USE_MOCK_CLOUD_API:', USE_MOCK_CLOUD_API);

const OPENWEBUI_TOKEN_KEYS = ['token', 'openwebui_token'];
const SESSION_ID_KEY = 'edge_session_id';

const clamp = (value: number, min: number, max: number) => {
	return Math.min(Math.max(value, min), max);
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const normalizeSplitPercents = ({
	edgePercent,
	cloudPercent,
	cutLayer,
	totalLayers
}: {
	edgePercent?: number;
	cloudPercent?: number;
	cutLayer: number;
	totalLayers: number;
}) => {
	const safeTotalLayers = Math.max(totalLayers, 1);
	const fallbackEdgePercent = Math.round(
		(clamp(cutLayer, 0, safeTotalLayers) / safeTotalLayers) * 100
	);

	let resolvedEdgePercent =
		typeof edgePercent === 'number'
			? edgePercent
			: typeof cloudPercent === 'number'
				? 100 - cloudPercent
				: fallbackEdgePercent;

	resolvedEdgePercent = clamp(Math.round(resolvedEdgePercent), 0, 100);

	let resolvedCloudPercent =
		typeof cloudPercent === 'number' ? cloudPercent : 100 - resolvedEdgePercent;

	resolvedCloudPercent = clamp(Math.round(resolvedCloudPercent), 0, 100);

	if (resolvedEdgePercent + resolvedCloudPercent !== 100) {
		resolvedCloudPercent = 100 - resolvedEdgePercent;
	}

	return {
		edgePercent: resolvedEdgePercent,
		cloudPercent: resolvedCloudPercent
	};
};

const summarizeStrategyDecision = (decision?: TaskStrategyDecision) => {
	const layerPartitions = Array.isArray(decision?.layer_partitions)
		? decision.layer_partitions
		: [];

	const edgeHeadCountTotal =
		typeof decision?.edge_head_count_total === 'number'
			? decision.edge_head_count_total
			: layerPartitions.reduce((sum, item) => sum + (item.edge_head_count ?? 0), 0);

	const cloudHeadCountTotal =
		typeof decision?.cloud_head_count_total === 'number'
			? decision.cloud_head_count_total
			: layerPartitions.reduce((sum, item) => sum + (item.cloud_head_count ?? 0), 0);

	const totalHeadCount = edgeHeadCountTotal + cloudHeadCountTotal;

	const edgePercent =
		totalHeadCount > 0 ? clamp(Math.round((edgeHeadCountTotal / totalHeadCount) * 100), 0, 100) : 0;

	const cloudPercent = totalHeadCount > 0 ? 100 - edgePercent : 0;

	return {
		edgeHeadCountTotal,
		cloudHeadCountTotal,
		totalHeadCount,
		edgePercent,
		cloudPercent,
		totalLayers: Math.max(layerPartitions.length, 1),
		layerPartitions
	};
};

const normalizeStoredToken = (raw: string | null) => {
	if (!raw) return null;

	try {
		const parsed = JSON.parse(raw);

		if (typeof parsed === 'string') return parsed;
		if (parsed && typeof parsed === 'object') {
			return parsed.token ?? parsed.access_token ?? raw;
		}
	} catch {
		// ignore
	}

	return raw;
};

const getOpenWebUIToken = () => {
	if (!isBrowser) return null;

	for (const key of OPENWEBUI_TOKEN_KEYS) {
		const token = normalizeStoredToken(window.localStorage.getItem(key));
		if (token) return token;
	}

	return null;
};

const getSessionId = () => {
	if (!isBrowser) return null;
	return window.localStorage.getItem(SESSION_ID_KEY) ?? null;
};

const setRuntimeToken = (token: string | null) => {
	collabState.update((s) => ({
		...s,
		token
	}));
};

const setRuntimeSessionId = (sessionId: string | null) => {
	collabState.update((s) => ({
		...s,
		sessionId
	}));
};

const setSessionId = (sessionId: string | null) => {
	if (!isBrowser) return;

	if (sessionId) {
		window.localStorage.setItem(SESSION_ID_KEY, sessionId);
	} else {
		window.localStorage.removeItem(SESSION_ID_KEY);
	}

	setRuntimeSessionId(sessionId);
};

const parseJsonSafely = async (res: Response) => {
	try {
		return await res.json();
	} catch {
		return null;
	}
};

const extractErrorMessage = (data: any, fallback: string) => {
	return data?.detail || data?.message || data?.error_detail || fallback;
};

class CloudApiError extends Error {
	status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = 'CloudApiError';
		this.status = status;
	}
}

const createDefaultSplit = (cutLayer = 16, totalLayers = 32) => {
	const safeTotalLayers = Math.max(totalLayers, 1);
	const safeCutLayer = clamp(Math.round(cutLayer), 0, safeTotalLayers);
	const { edgePercent, cloudPercent } = normalizeSplitPercents({
		cutLayer: safeCutLayer,
		totalLayers: safeTotalLayers
	});

	return {
		cutLayer: safeCutLayer,
		strategy: '待计算',
		totalLayers: safeTotalLayers,
		edgePercent,
		cloudPercent,
		edgeRange: `L0-L${Math.max(safeCutLayer - 1, 0)}`,
		cloudRange: `L${safeCutLayer}-L${Math.max(safeTotalLayers - 1, 0)}`,
		currentLayer: safeCutLayer,
		edgeHeadCountTotal: undefined,
		cloudHeadCountTotal: undefined,
		totalHeadCount: undefined,
		modelType: undefined,
		layerPartitions: []
	};
};

const initialSplit = createDefaultSplit();

const initialState: CollabState = {
	enabled: false,
	mode: 'single',
	ribbonExpanded: false,
	ribbonManuallyCollapsed: false,
	phase: 'idle',
	overallProgress: 0,

	token: getOpenWebUIToken(),
	sessionId: getSessionId(),
	taskId: null,
	backendStatus: 'idle',
	backendPhase: 'idle',
	message: '',
	queueStatus: null,
	queuePosition: null,
	runtimeBindingId: null,
	edgeSlotId: null,
	cloudSlotId: null,

	edge: {
		name: '边端模型',
		device: '边端设备',
		progress: 0,
		status: '',
		strategyProgress: 0,
		integrityProgress: 0,
		runtimeLoadProgress: 0,
		startLayer: 0,
		endLayer: 15
	},
	cloud: {
		name: '云端模型',
		device: '云端设备',
		progress: 0,
		status: '',
		strategyProgress: 0,
		integrityProgress: 0,
		runtimeLoadProgress: 0,
		startLayer: 16,
		endLayer: 31
	},
	split: initialSplit,
	network: {
		rttMs: 0,
		bandwidthMbps: 0,
		status: 'disconnected'
	},
	error: null
};

export const collabState = writable<CollabState>({ ...initialState });
export const scheduleModelCatalog = writable<ScheduleModelCatalogEntry[]>([]);
export const collabModelReleasing = writable(false);
export const collabReleaseRetryTaskId = writable<string | null>(null);

let pollTimer: number | null = null;
const TASK_POLL_INTERVAL_MS = 1000;
const PROGRESS_ANIMATION_INTERVAL_MS = 80;
const STRATEGY_PORTION = 50;
const LOADING_PORTION = 100 - STRATEGY_PORTION;
const strategyLoadedTaskIds = new Set<string>();
const strategyLoadingTaskIds = new Set<string>();
let activePreparationModelType: string | null = null;
let activePreparationPromise: Promise<BackendTask> | null = null;
let progressAnimationTimer: number | null = null;
let progressTargets = {
	overall: 0,
	edge: 0,
	cloud: 0
};
let taskStatusEventSource: EventSource | null = null;
let scheduleCatalogPromise: Promise<ScheduleModelCatalogEntry[]> | null = null;
let heartbeatTimer: number | null = null;
let lifecycleInstalled = false;
let preparationGeneration = 0;
const SESSION_HEARTBEAT_INTERVAL_MS = 30 * 60 * 1000;
const TASK_READY_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_CONSECUTIVE_STATUS_FAILURES = 12;
const SESSION_TASK_KEY = 'edge_collab_task';

const rememberTask = (sessionId: string, taskId: string, modelType: string) => {
	if (isBrowser)
		window.localStorage.setItem(SESSION_TASK_KEY, JSON.stringify({ sessionId, taskId, modelType }));
};
const rememberedTask = (sessionId: string): { taskId: string; modelType: string } | null => {
	if (!isBrowser) return null;
	try {
		const cached = JSON.parse(window.localStorage.getItem(SESSION_TASK_KEY) ?? 'null');
		return cached?.sessionId === sessionId &&
			typeof cached.taskId === 'string' &&
			typeof cached.modelType === 'string'
			? cached
			: null;
	} catch {
		return null;
	}
};
const assertPreparationCurrent = (generation: number) => {
	if (generation !== preparationGeneration) throw new Error('协同准备已被新的模型任务取代');
};
const fetchRuntimeSlots = async (): Promise<RuntimeSlotSnapshot[]> => {
	const res = await fetch(`${API_BASE}/schedule/runtime/slots`, {
		headers: getAuthorizedHeaders(),
		signal: AbortSignal.timeout(15000)
	});
	const data = await parseJsonSafely(res);
	if (!res.ok || !Array.isArray(data))
		throw new CloudApiError(
			res.status,
			extractErrorMessage(data, '无法确认当前模型资源状态，请检查网络后重试')
		);
	return data;
};

const clearProgressAnimation = () => {
	if (!isBrowser || progressAnimationTimer === null) return;

	window.clearInterval(progressAnimationTimer);
	progressAnimationTimer = null;
};

const stopTaskStatusStream = () => {
	if (!taskStatusEventSource) return;

	taskStatusEventSource.close();
	taskStatusEventSource = null;
};

const stepProgressToward = (current: number, target: number) => {
	const safeCurrent = clamp(Math.round(current ?? 0), 0, 100);
	const safeTarget = clamp(Math.round(target ?? 0), 0, 100);

	if (safeCurrent === safeTarget) return safeCurrent;
	if (safeTarget < safeCurrent) return safeTarget;

	const distance = safeTarget - safeCurrent;
	const step = clamp(Math.ceil(distance / 10), 1, 4);

	return Math.min(safeCurrent + step, safeTarget);
};

const animateProgressTo = (
	targets: { overall: number; edge: number; cloud: number },
	immediate = false
) => {
	progressTargets = {
		overall: clamp(Math.round(targets.overall), 0, 100),
		edge: clamp(Math.round(targets.edge), 0, 100),
		cloud: clamp(Math.round(targets.cloud), 0, 100)
	};

	if (immediate || !isBrowser) {
		clearProgressAnimation();
		collabState.update((s) => ({
			...s,
			overallProgress: progressTargets.overall,
			edge: {
				...s.edge,
				progress: progressTargets.edge
			},
			cloud: {
				...s.cloud,
				progress: progressTargets.cloud
			}
		}));
		return;
	}

	if (progressAnimationTimer !== null) {
		return;
	}

	progressAnimationTimer = window.setInterval(() => {
		let done = false;

		collabState.update((s) => {
			const nextOverall = stepProgressToward(s.overallProgress, progressTargets.overall);
			const nextEdge = stepProgressToward(s.edge.progress, progressTargets.edge);
			const nextCloud = stepProgressToward(s.cloud.progress, progressTargets.cloud);

			done =
				nextOverall === progressTargets.overall &&
				nextEdge === progressTargets.edge &&
				nextCloud === progressTargets.cloud;

			return {
				...s,
				overallProgress: nextOverall,
				edge: {
					...s.edge,
					progress: nextEdge
				},
				cloud: {
					...s.cloud,
					progress: nextCloud
				}
			};
		});

		if (done) {
			clearProgressAnimation();
		}
	}, PROGRESS_ANIMATION_INTERVAL_MS);
};

export const stopTaskPolling = () => {
	if (!isBrowser || pollTimer === null) return;
	window.clearTimeout(pollTimer);
	pollTimer = null;
};

const stopTaskStatusUpdates = () => {
	stopTaskStatusStream();
	stopTaskPolling();
};

export const resetCollabState = () => {
	preparationGeneration += 1;
	stopTaskStatusUpdates();
	clearProgressAnimation();
	strategyLoadedTaskIds.clear();
	strategyLoadingTaskIds.clear();
	activePreparationModelType = null;
	activePreparationPromise = null;
	collabReleaseRetryTaskId.set(null);
	collabState.set({
		...initialState,
		token: getOpenWebUIToken(),
		sessionId: getSessionId()
	});
};

export const setCollabRibbonExpanded = (expanded: boolean) => {
	collabState.update((s) => ({
		...s,
		ribbonExpanded: expanded,
		ribbonManuallyCollapsed: !expanded
	}));
};

export const toggleCollabRibbon = () => {
	collabState.update((s) => {
		const expanded = !s.ribbonExpanded;

		return {
			...s,
			ribbonExpanded: expanded,
			ribbonManuallyCollapsed: !expanded
		};
	});
};

export const clearSession = () => {
	setSessionId(null);
};

export const hasStoredSession = () => {
	return Boolean(getSessionId());
};

export const clearCloudToken = () => {
	clearSession();
};

export const hasStoredCloudToken = () => {
	return hasStoredSession();
};

const getAuthorizedHeaders = (options?: { includeSessionId?: boolean }) => {
	const token = getOpenWebUIToken();

	if (!token) {
		throw new Error('OpenWebUI 尚未登录，无法调用云端调度接口');
	}

	const headers: Record<string, string> = {
		Authorization: `Bearer ${token}`
	};

	if (options?.includeSessionId) {
		const sessionId = getSessionId();

		if (!sessionId) {
			throw new Error('session_id 不存在，请先调用 /api/v1/session/init');
		}

		headers['Session-Id'] = sessionId;
	}

	return headers;
};

export const loadScheduleModelCatalog = async (
	options: { force?: boolean } = {}
): Promise<ScheduleModelCatalogEntry[]> => {
	if (!isBrowser) return [];

	const cached = get(scheduleModelCatalog);
	if (!options.force && cached.length > 0) return cached;
	if (scheduleCatalogPromise) return scheduleCatalogPromise;

	scheduleCatalogPromise = (async () => {
		const res = await fetch(`${API_BASE}/schedule/models`, {
			signal: AbortSignal.timeout(15000),
			headers: getAuthorizedHeaders()
		});
		const data = await parseJsonSafely(res);

		if (res.status === 401) {
			throw new Error('OpenWebUI token 无效或已过期，无法加载可调度模型');
		}
		if (!res.ok || !Array.isArray(data)) {
			throw new Error(extractErrorMessage(data, '获取可调度模型失败'));
		}

		const catalog = data.filter((entry): entry is ScheduleModelCatalogEntry =>
			Boolean(
				entry &&
				typeof entry.model_type === 'string' &&
				typeof entry.runtime_model_type === 'string' &&
				Array.isArray(entry.capabilities)
			)
		);
		scheduleModelCatalog.set(catalog);
		return catalog;
	})();

	try {
		return await scheduleCatalogPromise;
	} finally {
		scheduleCatalogPromise = null;
	}
};

export const restoreCollabRuntime = async () => {
	if (!isBrowser || activePreparationPromise || get(collabModelReleasing) || !getSessionId()) return;
	const generation = preparationGeneration;
	const sessionId = getSessionId()!;
	const slots = await fetchRuntimeSlots();
	if (generation !== preparationGeneration || getSessionId() !== sessionId) return;
	const pair = findReadyRuntimePair(slots, sessionId, { allowPendingConfirmation: true });
	if (!pair) {
		if (
			generation === preparationGeneration &&
			getSessionId() === sessionId &&
			get(collabState).phase === 'ready'
		)
			resetCollabState();
		collabReleaseRetryTaskId.set(findIncompleteReleaseTaskId(slots, sessionId));
		return;
	}
	collabReleaseRetryTaskId.set(null);
	const [task, strategy] = await Promise.all([
		getTaskStatus(pair.edge.task_id!),
		getTaskStrategy(pair.edge.task_id!)
	]);
	if (
		generation !== preparationGeneration ||
		getSessionId() !== sessionId ||
		task.status !== 'completed'
	)
		return;
	if (
		strategy.task_id !== task.task_id ||
		strategy.model_type.toLowerCase() !== pair.edge.model_type?.toLowerCase() ||
		!runtimeConfirmationSatisfied(pair, strategy.decision)
	) {
		if (get(collabState).phase === 'ready') resetCollabState();
		return;
	}
	applyTaskToStore(task);
	applyStrategyToStore(strategy);
};

export const heartbeatSession = async (): Promise<boolean> => {
	if (!isBrowser) return false;
	const sessionId = getSessionId();
	const token = getOpenWebUIToken();
	const generation = preparationGeneration;
	if (!sessionId) return false;

	const res = await fetch(`${API_BASE}/session/heartbeat`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...getAuthorizedHeaders()
		},
		body: JSON.stringify({ session_id: sessionId })
	});
	const data = await parseJsonSafely(res);
	if (
		getSessionId() !== sessionId ||
		getOpenWebUIToken() !== token ||
		generation !== preparationGeneration
	)
		return false;

	if ([401, 403, 404, 409].includes(res.status)) {
		clearSession();
		throw new Error(extractErrorMessage(data, '协同会话已失效，请重新初始化'));
	}
	if (!res.ok) {
		throw new Error(extractErrorMessage(data, '协同会话心跳失败'));
	}

	setRuntimeSessionId(sessionId);
	return true;
};

const heartbeatWhenActive = () => {
	if (!isBrowser || document.visibilityState === 'hidden' || !getSessionId()) return;
	void heartbeatSession().catch((error) => {
		console.warn('协同会话心跳失败，将在下一周期重试:', error);
	});
};

export const installCollabLifecycle = () => {
	if (!isBrowser || lifecycleInstalled) return () => undefined;
	lifecycleInstalled = true;

	const refresh = () => {
		heartbeatWhenActive();
		void restoreCollabRuntime().catch(console.warn);
	};
	const onVisibilityChange = () => {
		if (document.visibilityState !== 'hidden') refresh();
	};
	const onOnline = () => refresh();
	document.addEventListener('visibilitychange', onVisibilityChange);
	window.addEventListener('online', onOnline);
	heartbeatTimer = window.setInterval(heartbeatWhenActive, SESSION_HEARTBEAT_INTERVAL_MS);
	refresh();

	return () => {
		document.removeEventListener('visibilitychange', onVisibilityChange);
		window.removeEventListener('online', onOnline);
		if (heartbeatTimer !== null) {
			window.clearInterval(heartbeatTimer);
			heartbeatTimer = null;
		}
		lifecycleInstalled = false;
	};
};

export const closeCollabSession = async (
	options: { suppressErrors?: boolean } = {}
): Promise<void> => {
	const sessionId = getSessionId();
	const token = getOpenWebUIToken();
	// Invalidate pending preparations before awaiting the network close.
	clearSession();
	resetCollabState();
	let closeError: Error | null = null;

	if (isBrowser && sessionId && token) {
		try {
			const res = await fetch(`${API_BASE}/session/close`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${token}`
				},
				body: JSON.stringify({ session_id: sessionId })
			});
			const data = await parseJsonSafely(res);
			if (!res.ok) {
				closeError = new Error(extractErrorMessage(data, '关闭协同会话失败'));
			}
		} catch (error) {
			closeError = error instanceof Error ? error : new Error('关闭协同会话失败');
		}
	}

	if (closeError && !options.suppressErrors) throw closeError;
};

export const releaseCollabModel = async () => {
	if (get(collabModelReleasing)) return;
	const { phase, taskId: readyTaskId } = get(collabState);
	const taskId = get(collabReleaseRetryTaskId) ?? (phase === 'ready' ? readyTaskId : null);
	if (!taskId) throw new Error('当前没有可以释放的模型');
	if (activePreparationPromise) throw new Error('模型正在准备，请等待完成后再释放');

	const sessionId = getSessionId();
	const token = getOpenWebUIToken();
	const generation = ++preparationGeneration;
	const headers = getAuthorizedHeaders({ includeSessionId: true });
	collabModelReleasing.set(true);
	try {
		await withPreparationLock(async (assertOwned) => {
			await assertOwned();
			if (generation !== preparationGeneration || getSessionId() !== sessionId || getOpenWebUIToken() !== token)
				throw new Error('协同会话已变化，请重试');
			if (USE_MOCK_CLOUD_API) return;
			const response = await fetch(`${API_BASE}/schedule/tasks/${encodeURIComponent(taskId)}/release`, {
				method: 'POST',
				headers,
				signal: AbortSignal.timeout(45000)
			});
			const data = await parseJsonSafely(response);
			if (!response.ok || data?.task_id !== taskId || !['released', 'already_released'].includes(data.status)) {
				throw new Error(extractErrorMessage(data, '未能确认两端均已释放，请重试'));
			}
		});
		if (generation === preparationGeneration && getSessionId() === sessionId) resetCollabState();
	} finally {
		collabModelReleasing.set(false);
	}
};

const inferUiPhase = (task: BackendTask): CollabPhase => {
	if (task.status === 'failed') return 'failed';
	if (task.status === 'completed') return 'ready';
	if (task.phase === 'strategy') return 'planning';
	if (task.phase === 'loading') return 'cloud_loading';
	return 'idle';
};

const buildNodeStatus = (
	phase: BackendTask['phase'],
	message: string,
	nodeStatus: string | undefined,
	nodeMessage: string | undefined,
	fallback: string
) => {
	if (phase === 'strategy') return '等待切分策略';
	return nodeMessage || nodeStatus || message || fallback;
};

const hasNumberValue = (value: unknown): value is number => {
	return typeof value === 'number' && Number.isFinite(value);
};

const weightedNodeProgress = (
	strategyProgress: number,
	integrityProgress: number,
	runtimeLoadProgress: number
) => {
	return clamp(
		Math.round(strategyProgress * 0.4 + integrityProgress * 0.3 + runtimeLoadProgress * 0.3),
		0,
		100
	);
};

const resolveNodeStepProgress = (
	task: BackendTask,
	side: 'edge' | 'cloud',
	progress: number,
	phaseProgress: number
) => {
	const strategyProgress =
		side === 'edge' ? task.edge_strategy_progress : task.cloud_strategy_progress;
	const integrityProgress =
		side === 'edge' ? task.edge_integrity_progress : task.cloud_integrity_progress;
	const runtimeLoadProgress =
		side === 'edge' ? task.edge_runtime_load_progress : task.cloud_runtime_load_progress;

	return {
		strategyProgress: clamp(
			strategyProgress ??
				(task.status === 'completed'
					? 100
					: task.phase === 'strategy'
						? phaseProgress
						: task.phase === 'loading'
							? 100
							: 0),
			0,
			100
		),
		integrityProgress: clamp(
			integrityProgress ??
				(task.status === 'completed' ? 100 : task.phase === 'loading' ? phaseProgress : 0),
			0,
			100
		),
		runtimeLoadProgress: clamp(
			runtimeLoadProgress ??
				(task.status === 'completed' ? 100 : task.phase === 'loading' ? progress : 0),
			0,
			100
		)
	};
};

const hasNodeStepProgress = (task: BackendTask, side: 'edge' | 'cloud') => {
	return side === 'edge'
		? hasNumberValue(task.edge_strategy_progress) ||
				hasNumberValue(task.edge_integrity_progress) ||
				hasNumberValue(task.edge_runtime_load_progress)
		: hasNumberValue(task.cloud_strategy_progress) ||
				hasNumberValue(task.cloud_integrity_progress) ||
				hasNumberValue(task.cloud_runtime_load_progress);
};

export const applyTaskToStore = (task: BackendTask) => {
	const phaseProgress = clamp(task.phase_progress ?? 0, 0, 100);
	const rawEdgeProgress = clamp(task.edge_progress ?? 0, 0, 100);
	const rawCloudProgress = clamp(task.cloud_progress ?? 0, 0, 100);
	const edgeLoadProgress = task.edge_progress !== undefined ? rawEdgeProgress : phaseProgress;
	const cloudLoadProgress = task.cloud_progress !== undefined ? rawCloudProgress : phaseProgress;
	const edgeStepProgress = resolveNodeStepProgress(task, 'edge', edgeLoadProgress, phaseProgress);
	const cloudStepProgress = resolveNodeStepProgress(
		task,
		'cloud',
		cloudLoadProgress,
		phaseProgress
	);
	const hasEdgeStepProgress = hasNodeStepProgress(task, 'edge');
	const hasCloudStepProgress = hasNodeStepProgress(task, 'cloud');

	let edgeProgress = 0;
	let cloudProgress = 0;

	if (hasNumberValue(task.edge_progress)) {
		edgeProgress = rawEdgeProgress;
	} else if (hasEdgeStepProgress) {
		edgeProgress = weightedNodeProgress(
			edgeStepProgress.strategyProgress,
			edgeStepProgress.integrityProgress,
			edgeStepProgress.runtimeLoadProgress
		);
	} else if (task.status === 'completed') {
		edgeProgress = 100;
	} else if (task.phase === 'strategy') {
		const strategyMapped = Math.round((phaseProgress / 100) * STRATEGY_PORTION);
		edgeProgress = strategyMapped;
	} else if (task.phase === 'loading') {
		edgeProgress = STRATEGY_PORTION + Math.round((edgeLoadProgress / 100) * LOADING_PORTION);
	}

	if (hasNumberValue(task.cloud_progress)) {
		cloudProgress = rawCloudProgress;
	} else if (hasCloudStepProgress) {
		cloudProgress = weightedNodeProgress(
			cloudStepProgress.strategyProgress,
			cloudStepProgress.integrityProgress,
			cloudStepProgress.runtimeLoadProgress
		);
	} else if (task.status === 'completed') {
		cloudProgress = 100;
	} else if (task.phase === 'strategy') {
		const strategyMapped = Math.round((phaseProgress / 100) * STRATEGY_PORTION);
		cloudProgress = strategyMapped;
	} else if (task.phase === 'loading') {
		cloudProgress = STRATEGY_PORTION + Math.round((cloudLoadProgress / 100) * LOADING_PORTION);
	}
	const overallProgress = clamp(
		task.overall_progress ?? Math.round((edgeProgress + cloudProgress) / 2),
		0,
		100
	);

	collabState.update((s) => ({
		...s,
		enabled: true,
		mode: 'edge_cloud',
		ribbonExpanded: !s.ribbonManuallyCollapsed,
		ribbonManuallyCollapsed: s.ribbonManuallyCollapsed,
		phase: inferUiPhase(task),
		overallProgress,
		token: getOpenWebUIToken(),
		taskId: task.task_id,
		backendStatus: task.status,
		backendPhase: task.phase,
		message: task.message ?? '',
		queueStatus: task.queue_status ?? null,
		queuePosition: task.queue_position ?? null,
		runtimeBindingId: task.runtime_binding_id ?? null,
		edgeSlotId: task.edge_slot_id ?? null,
		cloudSlotId: task.allocated_cloud_slot_id ?? task.cloud_slot_id ?? null,
		error: task.error_detail ?? null,
		edge: {
			...s.edge,
			progress: edgeProgress,
			status: buildNodeStatus(
				task.phase,
				task.message,
				task.edge_status,
				task.edge_message,
				'边端加载中'
			),
			strategyProgress: edgeStepProgress.strategyProgress,
			integrityProgress: edgeStepProgress.integrityProgress,
			runtimeLoadProgress: edgeStepProgress.runtimeLoadProgress
		},
		cloud: {
			...s.cloud,
			progress: cloudProgress,
			status: buildNodeStatus(
				task.phase,
				task.message,
				task.cloud_status,
				task.cloud_message,
				'云端加载中'
			),
			strategyProgress: cloudStepProgress.strategyProgress,
			integrityProgress: cloudStepProgress.integrityProgress,
			runtimeLoadProgress: cloudStepProgress.runtimeLoadProgress
		},
		split: {
			...s.split,
			strategy:
				task.phase === 'strategy'
					? '正在计算策略'
					: task.status === 'completed'
						? '策略已生效'
						: '策略已生成'
		},
		network: {
			...s.network,
			status:
				task.status === 'completed'
					? 'connected'
					: task.status === 'failed'
						? 'disconnected'
						: 'connecting'
		}
	}));

	animateProgressTo(
		{
			overall: get(collabState).overallProgress,
			edge: edgeProgress,
			cloud: cloudProgress
		},
		task.status === 'completed' || task.status === 'failed'
	);
};

export const applyStrategyToStore = (strategyData: TaskStrategyResponse) => {
	const summary = summarizeStrategyDecision(strategyData.decision);

	collabState.update((s) => ({
		...s,
		split: {
			...s.split,
			strategy: '策略已生成',
			totalLayers: summary.totalLayers,
			edgePercent: summary.edgePercent,
			cloudPercent: summary.cloudPercent,
			edgeHeadCountTotal: summary.edgeHeadCountTotal,
			cloudHeadCountTotal: summary.cloudHeadCountTotal,
			totalHeadCount: summary.totalHeadCount,
			modelType: strategyData.model_type,
			layerPartitions: summary.layerPartitions
		}
	}));
};

const mockTaskStore = new Map<
	string,
	{
		startAt: number;
		failAt: MockFailStage;
		modelType: string;
		sessionId: string;
	}
>();

const mockNowIso = () => new Date().toISOString();

const mockInitSession = async (): Promise<SessionInitResponse> => {
	await wait(100);

	if (MOCK_FAIL_STAGE === 'login' || MOCK_FAIL_STAGE === 'session_init') {
		throw new Error('mock: session 初始化失败');
	}

	const sessionId = `mock-session-${Date.now()}`;
	const edgeDeviceIp = resolveEdgeDeviceIp();

	setRuntimeToken(getOpenWebUIToken());
	setSessionId(sessionId);

	return {
		session_id: sessionId,
		openwebui_user_id: 'mock-user-id',
		openwebui_username: 'mock-user',
		openwebui_role: 'user',
		edge_device: {
			id: 'edge_A',
			name: '边端 A',
			type: 'edge',
			ip: edgeDeviceIp
		},
		cloud_device: {
			id: 'cloud',
			name: '云端主机',
			type: 'cloud',
			ip: '10.144.144.2'
		},
		message: 'mock: session 初始化成功'
	};
};

const mockTriggerScheduleTask = async (modelType: string): Promise<BackendTask> => {
	await wait(300);

	if (MOCK_FAIL_STAGE === 'trigger') {
		throw new Error('mock: 任务创建失败');
	}

	const sessionId = getSessionId();
	if (!sessionId) {
		throw new Error('mock: session_id 不存在，请先初始化会话');
	}

	const taskId = `mock-task-${Date.now()}`;

	mockTaskStore.set(taskId, {
		startAt: Date.now(),
		failAt: MOCK_FAIL_STAGE,
		modelType,
		sessionId
	});

	return {
		task_id: taskId,
		status: 'accepted',
		phase: 'strategy',
		phase_progress: 0,
		overall_progress: 0,
		message: '任务已受理，开始计算切分策略',
		edge_message: '边端等待策略结果',
		cloud_message: '云端等待策略结果',
		created_at: mockNowIso(),
		updated_at: mockNowIso()
	};
};

const mockGetTaskStatus = async (taskId: string): Promise<BackendTask> => {
	await wait(150);

	const task = mockTaskStore.get(taskId);

	if (!task) {
		throw new Error('mock: 任务不存在');
	}

	const elapsed = Date.now() - task.startAt;

	if (task.failAt === 'strategy' && elapsed >= 1800) {
		return {
			task_id: taskId,
			status: 'failed',
			phase: 'strategy',
			phase_progress: 58,
			overall_progress: 24,
			message: '切分策略计算失败',
			edge_message: '边端等待策略结果',
			cloud_message: '云端等待策略结果',
			error_detail: 'mock: strategy service unavailable',
			created_at: mockNowIso(),
			updated_at: mockNowIso()
		};
	}

	if (elapsed < 3000) {
		const phaseProgress = Math.min(100, Math.floor((elapsed / 3000) * 100));
		const stepProgress = Math.min(100, Math.floor((elapsed / 3000) * 100));
		return {
			task_id: taskId,
			status: elapsed < 500 ? 'accepted' : 'running',
			phase: 'strategy',
			phase_progress: phaseProgress,
			overall_progress: Math.floor(phaseProgress * 0.4),
			message: phaseProgress < 100 ? '正在计算切分策略' : '策略已生成，等待加载',
			edge_progress: Math.floor(phaseProgress * 0.4),
			cloud_progress: Math.floor(phaseProgress * 0.4),
			edge_strategy_progress: stepProgress,
			edge_integrity_progress: 0,
			edge_runtime_load_progress: 0,
			cloud_strategy_progress: stepProgress,
			cloud_integrity_progress: 0,
			cloud_runtime_load_progress: 0,
			edge_message: '边端等待策略结果',
			cloud_message: '云端等待策略结果',
			error_detail: null,
			created_at: mockNowIso(),
			updated_at: mockNowIso()
		};
	}

	if (task.failAt === 'loading' && elapsed >= 5200) {
		return {
			task_id: taskId,
			status: 'failed',
			phase: 'loading',
			phase_progress: 44,
			overall_progress: 66,
			message: '边端模型加载失败',
			edge_progress: 45,
			cloud_progress: 35,
			edge_strategy_progress: 100,
			edge_integrity_progress: 100,
			edge_runtime_load_progress: 45,
			cloud_strategy_progress: 100,
			cloud_integrity_progress: 100,
			cloud_runtime_load_progress: 35,
			edge_status: 'loading',
			cloud_status: 'loading',
			edge_message: '边端正在加载模型权重',
			cloud_message: '云端正在初始化推理上下文',
			error_detail: 'mock: edge runtime load failed',
			created_at: mockNowIso(),
			updated_at: mockNowIso()
		};
	}

	if (elapsed < 8000) {
		const loadingElapsed = elapsed - 3000;
		const phaseProgress = Math.min(100, Math.floor((loadingElapsed / 5000) * 100));
		const edgeProgress = Math.min(100, Math.floor((loadingElapsed / 4000) * 100));
		const cloudProgress = Math.min(100, Math.floor((loadingElapsed / 5000) * 100));

		return {
			task_id: taskId,
			status: 'running',
			phase: 'loading',
			phase_progress: phaseProgress,
			overall_progress: 40 + Math.floor(phaseProgress * 0.6),
			message: cloudProgress < 100 ? '边云模型加载中' : '等待通信握手完成',
			edge_progress: edgeProgress,
			cloud_progress: cloudProgress,
			edge_strategy_progress: 100,
			edge_integrity_progress: 100,
			edge_runtime_load_progress: edgeProgress,
			cloud_strategy_progress: 100,
			cloud_integrity_progress: 100,
			cloud_runtime_load_progress: cloudProgress,
			edge_status: edgeProgress >= 100 ? 'ready' : edgeProgress > 0 ? 'loading' : 'dispatching',
			cloud_status: cloudProgress >= 100 ? 'ready' : cloudProgress > 0 ? 'loading' : 'dispatching',
			edge_message: edgeProgress >= 100 ? '边端就绪' : '边端正在加载模型权重',
			cloud_message: cloudProgress >= 100 ? '云端就绪' : '云端正在初始化推理上下文',
			error_detail: null,
			created_at: mockNowIso(),
			updated_at: mockNowIso()
		};
	}

	return {
		task_id: taskId,
		status: 'completed',
		phase: 'completed',
		phase_progress: 100,
		overall_progress: 100,
		message: '边云模型均已就绪',
		edge_progress: 100,
		cloud_progress: 100,
		edge_strategy_progress: 100,
		edge_integrity_progress: 100,
		edge_runtime_load_progress: 100,
		cloud_strategy_progress: 100,
		cloud_integrity_progress: 100,
		cloud_runtime_load_progress: 100,
		edge_status: 'ready',
		cloud_status: 'ready',
		edge_message: '边端就绪',
		cloud_message: '云端就绪',
		error_detail: null,
		created_at: mockNowIso(),
		updated_at: mockNowIso()
	};
};

const mockGetTaskStrategy = async (taskId: string): Promise<TaskStrategyResponse> => {
	await wait(120);

	return {
		task_id: taskId,
		model_type: 'llama-3.2-3b',
		decision: {
			edge_head_count_total: 336,
			cloud_head_count_total: 1000,
			layer_partitions: Array.from({ length: 28 }, (_, layerId) => ({
				layer_id: layerId,
				head_assignments: Array.from({ length: 24 }, (_, i) => (i % 2 === 0 ? 0 : 1)),
				ffn_assignment: layerId % 2,
				edge_head_count: 12,
				cloud_head_count: 12
			}))
		}
	};
};

export const initSession = async (generation?: number): Promise<SessionInitResponse> => {
	if (USE_MOCK_CLOUD_API) {
		return mockInitSession();
	}

	const openwebuiToken = getOpenWebUIToken();

	if (!openwebuiToken) {
		throw new Error('OpenWebUI 尚未登录，无法初始化边端会话');
	}

	const edgeDeviceIp = resolveEdgeDeviceIp();

	const res = await fetch(`${API_BASE}/session/init`, {
		signal: AbortSignal.timeout(15000),
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${openwebuiToken}`
		},
		body: JSON.stringify({
			edge_device_ip: edgeDeviceIp
		})
	});

	const data = await parseJsonSafely(res);

	if (!res.ok) {
		throw new Error(extractErrorMessage(data, 'session 初始化失败'));
	}

	const sessionId = data?.session_id;
	if (!sessionId) {
		throw new Error('session 初始化成功，但返回中没有 session_id');
	}

	if (generation !== undefined) assertPreparationCurrent(generation);
	setRuntimeToken(openwebuiToken);
	setSessionId(sessionId);

	return data as SessionInitResponse;
};

export const triggerScheduleTask = async (
	modelType: string,
	generation?: number
): Promise<BackendTask> => {
	if (USE_MOCK_CLOUD_API) {
		return mockTriggerScheduleTask(modelType);
	}

	const res = await fetch(`${API_BASE}/schedule/trigger`, {
		signal: AbortSignal.timeout(15000),
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...getAuthorizedHeaders({ includeSessionId: true })
		},
		body: JSON.stringify({
			model_type: modelType
		})
	});

	const data = await parseJsonSafely(res);
	if (generation !== undefined) assertPreparationCurrent(generation);

	if (res.status === 401) {
		clearSession();
		throw new Error('OpenWebUI token 无效、过期，或 Session-Id 与当前 token 不匹配');
	}

	if (!res.ok) {
		throw new Error(extractErrorMessage(data, '任务创建失败'));
	}

	return data as BackendTask;
};

export const getTaskStatus = async (taskId: string) => {
	if (USE_MOCK_CLOUD_API) {
		return mockGetTaskStatus(taskId);
	}

	const res = await fetch(`${API_BASE}/schedule/tasks/${taskId}`, {
		signal: AbortSignal.timeout(15000),
		headers: {
			...getAuthorizedHeaders()
		}
	});

	const data = await parseJsonSafely(res);

	if (res.status === 401) {
		throw new CloudApiError(401, 'OpenWebUI token 无效或已过期，请重新登录 OpenWebUI');
	}

	if (!res.ok) {
		throw new CloudApiError(res.status, extractErrorMessage(data, '获取任务状态失败'));
	}

	return data as BackendTask;
};

const buildTaskStatusStreamUrl = (taskId: string) => {
	const token = getOpenWebUIToken();
	if (!token) {
		throw new Error('OpenWebUI 尚未登录，无法订阅任务状态流');
	}

	const url = new URL(`${API_BASE}/schedule/tasks/${taskId}/stream`, window.location.origin);
	url.searchParams.set('token', token);

	return url.toString();
};

export const getTaskStrategy = async (taskId: string): Promise<TaskStrategyResponse> => {
	if (USE_MOCK_CLOUD_API) {
		return mockGetTaskStrategy(taskId);
	}

	const res = await fetch(`${API_BASE}/schedule/tasks/${taskId}/strategy`, {
		signal: AbortSignal.timeout(15000),
		headers: {
			...getAuthorizedHeaders()
		}
	});

	const data = await parseJsonSafely(res);

	if (res.status === 401) {
		throw new CloudApiError(401, 'OpenWebUI token 无效或已过期，请重新登录 OpenWebUI');
	}

	if (!res.ok) {
		throw new CloudApiError(res.status, extractErrorMessage(data, '获取切分策略失败'));
	}

	return data as TaskStrategyResponse;
};

const ensureTaskStrategyLoaded = (taskId: string) => {
	const generation = preparationGeneration;
	if (strategyLoadedTaskIds.has(taskId) || strategyLoadingTaskIds.has(taskId)) {
		return;
	}

	strategyLoadingTaskIds.add(taskId);

	void getTaskStrategy(taskId)
		.then((strategy) => {
			if (generation !== preparationGeneration || get(collabState).taskId !== taskId) return;
			applyStrategyToStore(strategy);
			strategyLoadedTaskIds.add(taskId);
		})
		.catch((error) => {
			console.warn('获取切分策略失败:', error);
		})
		.finally(() => {
			strategyLoadingTaskIds.delete(taskId);
		});
};

const waitForTaskReady = async (
	taskId: string,
	generation: number,
	assertLockOwned: () => Promise<void>
): Promise<BackendTask> => {
	const deadline = Date.now() + TASK_READY_TIMEOUT_MS;
	let consecutiveFailures = 0;

	while (Date.now() < deadline) {
		if (generation !== preparationGeneration) {
			throw new Error('协同准备已被新的模型任务取代');
		}

		try {
			const task = await getTaskStatus(taskId);
			assertPreparationCurrent(generation);
			if (task.status === 'completed') {
				const strategy = await getTaskStrategy(task.task_id);
				await assertLockOwned();
				assertPreparationCurrent(generation);
				applyTaskToStore(task);
				applyStrategyToStore(strategy);
				return task;
			}
			if (task.status === 'failed') {
				throw new CloudApiError(
					409,
					`${task.error_detail || task.message || '协同任务失败'}（任务 ${task.task_id.slice(0, 8)}）`
				);
			}

			applyTaskToStore(task);
			if (task.phase === 'loading') ensureTaskStrategyLoaded(task.task_id);
			consecutiveFailures = 0;
			await wait(TASK_POLL_INTERVAL_MS);
		} catch (error) {
			assertPreparationCurrent(generation);
			if (error instanceof CloudApiError && [401, 403, 404, 409].includes(error.status)) {
				throw error;
			}

			consecutiveFailures += 1;
			if (consecutiveFailures >= MAX_CONSECUTIVE_STATUS_FAILURES) {
				throw new Error(`任务状态连续 ${consecutiveFailures} 次获取失败，请检查网络后重试`);
			}

			collabState.update((state) => ({
				...state,
				message: `状态连接中断，正在重试（${consecutiveFailures}/${MAX_CONSECUTIVE_STATUS_FAILURES}）`,
				network: {
					...state.network,
					status: 'disconnected'
				}
			}));
			await wait(Math.min(1000 * 2 ** Math.min(consecutiveFailures - 1, 3), 5000));
		}
	}

	throw new Error('模型准备超时，请稍后重试或结束当前协同会话');
};

export const startTaskPolling = (taskId: string) => {
	if (!isBrowser) return;

	stopTaskStatusStream();
	stopTaskPolling();

	const poll = async () => {
		try {
			const task = await getTaskStatus(taskId);

			applyTaskToStore(task);

			if (task.phase === 'loading' || task.phase === 'completed') {
				ensureTaskStrategyLoaded(task.task_id);
			}

			if (task.status === 'completed' || task.status === 'failed') {
				stopTaskPolling();
				return;
			}

			pollTimer = window.setTimeout(poll, TASK_POLL_INTERVAL_MS);
		} catch (error) {
			const message = error instanceof Error ? error.message : '轮询失败';
			collabState.update((s) => ({
				...s,
				enabled: true,
				phase: 'failed',
				error: message,
				network: {
					...s.network,
					status: 'disconnected'
				}
			}));
			stopTaskPolling();
		}
	};

	void poll();
};

const startTaskStatusStream = (taskId: string) => {
	if (!isBrowser || USE_MOCK_CLOUD_API) return false;

	stopTaskStatusStream();

	try {
		taskStatusEventSource = new EventSource(buildTaskStatusStreamUrl(taskId));
	} catch (error) {
		console.warn('任务状态 SSE 初始化失败，回退到轮询:', error);
		return false;
	}

	taskStatusEventSource.onopen = () => {
		stopTaskPolling();
	};

	taskStatusEventSource.onmessage = (event) => {
		if (!event.data) return;

		try {
			const task = JSON.parse(event.data) as BackendTask;
			applyTaskToStore(task);

			if (task.phase === 'loading' || task.phase === 'completed') {
				ensureTaskStrategyLoaded(task.task_id);
			}

			if (task.status === 'completed' || task.status === 'failed') {
				stopTaskStatusUpdates();
			}
		} catch (error) {
			console.warn('任务状态 SSE 数据解析失败:', error);
		}
	};

	taskStatusEventSource.onerror = () => {
		stopTaskStatusStream();
		startTaskPolling(taskId);
	};

	return true;
};

const hasActiveTaskStatusUpdates = () => {
	return pollTimer !== null || taskStatusEventSource !== null;
};

const startTaskStatusUpdates = (taskId: string) => {
	if (!startTaskStatusStream(taskId)) {
		startTaskPolling(taskId);
	}
};

export const startRealCollabPreparation = async (
	modelType: string,
	payload?: {
		edgeModel?: string;
		cloudModel?: string;
		edgeDevice?: string;
		cloudDevice?: string;
		cutLayer?: number;
		totalLayers?: number;
		strategy?: string;
		edgePercent?: number;
		cloudPercent?: number;
		edgeStorageLimitGb?: number;
	}
) => {
	const requestedModelKey = normalizeModelKey(modelType);
	if (!requestedModelKey) throw new Error('未指定需要调度的模型');
	if (get(collabModelReleasing)) throw new Error('正在释放模型，请稍后重试');

	if (activePreparationPromise) {
		if (normalizeModelKey(activePreparationModelType) === requestedModelKey)
			return activePreparationPromise;
		throw new Error('另一个模型正在准备，请等待完成后再切换');
	}

	activePreparationModelType = modelType;
	const generation = ++preparationGeneration;
	let submittedTaskId: string | null = null;
	const prepare = async (assertLockOwned: () => Promise<void>) => {
		const verifyLease = async () => {
			try {
				await assertLockOwned();
			} catch (error) {
				throw new CloudApiError(
					409,
					error instanceof Error ? error.message : '模型准备锁已失效，请重试'
				);
			}
		};
		assertPreparationCurrent(generation);
		const catalog = await loadScheduleModelCatalog();
		assertPreparationCurrent(generation);
		const catalogEntry = findScheduleModelEntry(catalog, modelType);
		if (!catalogEntry) throw new Error(`模型 ${modelType} 不在当前正式调度目录中`);
		const canonicalModelType = catalogEntry.model_type;
		const session = await initSession(generation);
		assertPreparationCurrent(generation);
		const slots = await fetchRuntimeSlots();
		assertPreparationCurrent(generation);
		const pair = findReadyRuntimePair(slots, session.session_id, {
			allowPendingConfirmation: true
		});
		const matches = (name: string | null) =>
			Boolean(name && findScheduleModelEntry(catalog, name)?.model_type === canonicalModelType);

		if (pair && matches(pair.edge.model_type)) {
			const [task, strategy] = await Promise.all([
				getTaskStatus(pair.edge.task_id!),
				getTaskStrategy(pair.edge.task_id!)
			]);
			await verifyLease();
			assertPreparationCurrent(generation);
			if (task.status !== 'completed' || !matches(strategy.model_type)) {
				throw new Error('当前模型任务与资源状态不一致，请稍后重试');
			}
			if (
				strategy.task_id !== task.task_id ||
				!runtimeConfirmationSatisfied(pair, strategy.decision)
			) {
				throw new Error('当前模型尚未通过所需的完整性确认，请稍后重试');
			}
			stopTaskStatusUpdates();
			applyTaskToStore(task);
			applyStrategyToStore(strategy);
			rememberTask(session.session_id, task.task_id, canonicalModelType);
			return task;
		}

		const owned = slots.filter((slot) => slot.owner_session_id === session.session_id);
		if (owned.some((slot) => slot.active_request_count > 0 || slot.model_state === 'draining')) {
			throw new Error('当前模型仍有推理请求或正在卸载，请停止生成并等待结束后再切换');
		}
		const previous = rememberedTask(session.session_id);
		if (previous) {
			let previousTask: BackendTask | null = null;
			try {
				previousTask = await getTaskStatus(previous.taskId);
			} catch (error) {
				if (!(error instanceof CloudApiError && error.status === 404)) throw error;
			}
			assertPreparationCurrent(generation);
			if (previousTask && !['completed', 'failed', 'rejected'].includes(previousTask.status)) {
				const strategyModel = previous.modelType;
				// Do not replace an in-flight task with a second model request.
				if (!matches(strategyModel)) throw new Error('已有模型准备任务进行中，请等待完成后再操作');
				collabState.update((state) => ({
					...state,
					split: { ...state.split, modelType: canonicalModelType }
				}));
				applyTaskToStore(previousTask);
				return await waitForTaskReady(previousTask.task_id, generation, verifyLease);
			}
		}
		const currentModel = pair?.edge.model_type ?? owned.find((slot) => slot.model_type)?.model_type;
		if (
			currentModel &&
			!matches(currentModel) &&
			!window.confirm(
				`当前加载的是 ${currentModel}。是否切换为 ${canonicalModelType}？切换会重新加载边云模型。`
			)
		)
			throw new Error('已取消模型切换，原模型保持不变');
		assertPreparationCurrent(generation);
		stopTaskStatusUpdates();
		strategyLoadedTaskIds.clear();
		strategyLoadingTaskIds.clear();

		const defaultTotalLayers = catalogEntry.architecture === 'bert' ? 12 : 28;
		const totalLayers = Math.max(payload?.totalLayers ?? defaultTotalLayers, 1);
		const defaultCutLayer = catalogEntry.architecture === 'bert' ? 0 : Math.round(totalLayers / 2);
		const cutLayer = clamp(Math.round(payload?.cutLayer ?? defaultCutLayer), 0, totalLayers);
		const { edgePercent, cloudPercent } = normalizeSplitPercents({
			edgePercent: payload?.edgePercent,
			cloudPercent: payload?.cloudPercent,
			cutLayer,
			totalLayers
		});

		assertPreparationCurrent(generation);
		await verifyLease();
		assertPreparationCurrent(generation);
		const task = await triggerScheduleTask(canonicalModelType, generation);
		assertPreparationCurrent(generation);
		if (task.status === 'rejected') throw new CloudApiError(409, task.message || '调度请求被拒绝');
		submittedTaskId = task.task_id;
		rememberTask(session.session_id, task.task_id, canonicalModelType);

		collabState.update((s) => ({
			...s,
			enabled: true,
			mode: 'edge_cloud',
			ribbonExpanded: true,
			ribbonManuallyCollapsed: false,
			phase: 'planning',
			overallProgress: 0,
			token: getOpenWebUIToken(),
			sessionId: session.session_id,
			taskId: task.task_id,
			backendStatus: task.status,
			backendPhase: task.phase,
			message: task.message ?? session.message ?? '任务已受理，开始计算切分策略',
			queueStatus: task.queue_status ?? null,
			queuePosition: task.queue_position ?? null,
			runtimeBindingId: task.runtime_binding_id ?? null,
			edgeSlotId: task.edge_slot_id ?? null,
			cloudSlotId: task.allocated_cloud_slot_id ?? task.cloud_slot_id ?? null,
			error: null,
			edge: {
				...s.edge,
				name: payload?.edgeModel ?? catalogEntry.runtime_model_type,
				device:
					payload?.edgeDevice ?? session.edge_device?.name ?? session.edge_device?.ip ?? '边端设备',
				progress: 0,
				status: '等待切分策略',
				strategyProgress: 0,
				integrityProgress: 0,
				runtimeLoadProgress: 0,
				startLayer: 0,
				endLayer: Math.max(cutLayer - 1, 0)
			},
			cloud: {
				...s.cloud,
				name: payload?.cloudModel ?? catalogEntry.runtime_model_type,
				device:
					payload?.cloudDevice ??
					session.cloud_device?.name ??
					session.cloud_device?.ip ??
					'云端设备',
				progress: 0,
				status: '等待切分策略',
				strategyProgress: 0,
				integrityProgress: 0,
				runtimeLoadProgress: 0,
				startLayer: cutLayer,
				endLayer: Math.max(totalLayers - 1, 0)
			},
			split: {
				cutLayer,
				strategy: payload?.strategy ?? '正在计算策略',
				totalLayers,
				edgePercent,
				cloudPercent,
				edgeRange: `L0-L${Math.max(cutLayer - 1, 0)}`,
				cloudRange: `L${cutLayer}-L${Math.max(totalLayers - 1, 0)}`,
				currentLayer: cutLayer,
				edgeHeadCountTotal: undefined,
				cloudHeadCountTotal: undefined,
				totalHeadCount: undefined,
				modelType: canonicalModelType,
				layerPartitions: []
			},
			network: {
				rttMs: 0,
				bandwidthMbps: 0,
				status: 'connecting'
			}
		}));

		applyTaskToStore(task);
		return await waitForTaskReady(task.task_id, generation, verifyLease);
	};
	const preparationPromise = withPreparationLock(prepare);
	activePreparationPromise = preparationPromise;

	try {
		return await preparationPromise;
	} catch (error) {
		const message = error instanceof Error ? error.message : '协同任务准备失败';
		if (
			generation === preparationGeneration &&
			submittedTaskId &&
			get(collabState).taskId === submittedTaskId
		) {
			collabState.update((state) => ({
				...state,
				enabled: true,
				phase: 'failed',
				message,
				error: message,
				network: { ...state.network, status: 'disconnected' }
			}));
		}
		throw error;
	} finally {
		if (activePreparationPromise === preparationPromise) {
			activePreparationPromise = null;
			activePreparationModelType = null;
		}
	}
};
