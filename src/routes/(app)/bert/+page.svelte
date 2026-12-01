<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import ReleaseModelButton from '$lib/components/collab/ReleaseModelButton.svelte';

	import {
		classifyBertText,
		createBertEmbedding,
		type BertClassificationResponse,
		type BertEmbeddingResponse
	} from '$lib/apis/modelsplit';
	import {
		collabModelReleasing,
		collabState,
		findScheduleModelEntry,
		loadScheduleModelCatalog,
		modelSupportsCapability,
		scheduleModelCatalog,
		startRealCollabPreparation
	} from '$lib/stores/collab';

	type WorkspaceMode = 'classification' | 'embeddings';

	let mode: WorkspaceMode = 'classification';
	let text = '研究团队发布了新一代处理器，芯片采用先进制程并支持高性能计算。';
	let busy = false;
	let catalogLoading = true;
	let error = '';
	let classification: BertClassificationResponse | null = null;
	let embeddingResponse: BertEmbeddingResponse | null = null;
	let activeController: AbortController | null = null;

	const erlangshen = 'Erlangshen-MegatronBert-3.9B-Chinese';
	$: bertEntry =
		findScheduleModelEntry($scheduleModelCatalog, erlangshen) ??
		findScheduleModelEntry($scheduleModelCatalog, 'BERT-Base-Uncased');
	$: embeddingWidth = bertEntry?.model_type === erlangshen ? 2816 : 768;
	$: bertReady =
		Boolean(bertEntry) && $collabState.phase === 'ready' &&
		$collabState.split?.modelType?.toLowerCase() === bertEntry?.model_type.toLowerCase();
	$: embedding = embeddingResponse?.data?.[0]?.embedding ?? [];
	$: vectorMaximum = Math.max(...embedding.map((value) => Math.abs(value)), 0.000001);
	$: vectorBars = embedding
		.filter((_, index) => index % 8 === 0)
		.slice(0, 96)
		.map((value) => ({
			value,
			height: Math.max(8, Math.round((Math.abs(value) / vectorMaximum) * 100))
		}));
	$: vectorNorm = Math.sqrt(embedding.reduce((sum, value) => sum + value * value, 0));
	$: orderedScores = [...(classification?.scores ?? [])].sort(
		(a, b) => b.probability - a.probability
	);

	const labelNames: Record<string, string> = {
		World: '国际',
		Sports: '体育',
		Business: '商业',
		'Sci/Tech': '科技'
	};

	onMount(async () => {
		try {
			await loadScheduleModelCatalog();
		} catch (loadError) {
			error = loadError instanceof Error ? loadError.message : '无法加载正式模型目录';
		} finally {
			catalogLoading = false;
		}
	});

	onDestroy(() => activeController?.abort());

	const prepareEncoder = async () => {
		if (!bertEntry) throw new Error('当前正式调度目录没有可用的编码模型');
		const capability = mode === 'classification' ? 'text_classification' : 'embeddings';
		if (!modelSupportsCapability(bertEntry, capability)) {
			throw new Error(`当前编码模型不支持 ${capability}`);
		}

		await startRealCollabPreparation(bertEntry.model_type, {
			edgeModel: bertEntry.runtime_model_type,
			cloudModel: bertEntry.runtime_model_type,
			totalLayers: bertEntry.model_type === erlangshen ? 48 : 12,
			cutLayer: bertEntry.model_type === erlangshen ? 8 : 0,
			strategy: '固定编码切分'
		});
	};

	const run = async () => {
		const input = text.trim();
		if (!input) {
			toast.error('请输入需要分析的文本');
			return;
		}
		if (input.length > 16384) {
			toast.error('输入不能超过 16384 个字符');
			return;
		}

		activeController?.abort();
		activeController = new AbortController();
		busy = true;
		error = '';
		classification = null;
		embeddingResponse = null;

		try {
			await prepareEncoder();
			if (activeController?.signal.aborted) return;
			const token = localStorage.token;
			if (!token) throw new Error('OpenWebUI 登录状态已失效，请重新登录');

			if (mode === 'classification') {
				classification = await classifyBertText(
					token,
					input,
					bertEntry?.runtime_model_type,
					activeController.signal
				);
			} else {
				const response = await createBertEmbedding(
					token,
					input,
					bertEntry?.runtime_model_type,
					activeController.signal
				);
				const responseEmbedding = response.data?.[0]?.embedding ?? [];
				if (responseEmbedding.length !== embeddingWidth) {
					throw new Error(`模型返回了 ${responseEmbedding.length} 维向量，预期为 ${embeddingWidth} 维`);
				}
				embeddingResponse = response;
			}
		} catch (runError) {
			if (runError instanceof DOMException && runError.name === 'AbortError') return;
			error = runError instanceof Error ? runError.message : '编码请求失败';
			toast.error(error);
		} finally {
			busy = false;
			activeController = null;
		}
	};
</script>

<svelte:head>
	<title>文本工作台</title>
</svelte:head>

<div
	class="h-screen max-h-[100dvh] w-full min-w-0 flex-1 overflow-y-auto bg-white dark:bg-[#0B1220]"
>
	<div class="mx-auto w-full max-w-[1380px] px-4 py-6 md:px-8 md:py-9">
		<header class="border-b border-slate-200/80 pb-6 dark:border-white/10">
			<div class="flex flex-wrap items-start justify-between gap-4">
				<div class="max-w-3xl">
					<div
						class="font-mono text-[11px] font-semibold uppercase tracking-[0.22em] text-sky-600 dark:text-sky-300"
					>
						Edge / cloud encoder
					</div>
					<h1
						class="mt-2 text-3xl font-semibold tracking-[-0.035em] text-slate-950 dark:text-white md:text-4xl"
					>
						文本工作台
					</h1>
					<p class="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
						生成 {embeddingWidth} 维文本向量，或对新闻进行国际、体育、商业与科技四类主题分类。
					</p>
					{#if bertEntry}
						<p class="mt-2 text-sm text-slate-600 dark:text-slate-300">{bertEntry.model_type}</p>
					{/if}
				</div>

				<div
					class="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs dark:border-white/10 dark:bg-white/[0.04]"
				>
					<div class="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
						<span
							class="h-2 w-2 rounded-full {bertReady
								? 'bg-emerald-500'
								: busy
									? 'animate-pulse bg-sky-500'
									: 'bg-slate-400'}"
						></span>
						{bertReady ? '边云运行时已就绪' : busy ? '正在准备边云运行时' : '将在请求时准备模型'}
						<ReleaseModelButton disabled={busy} />
					</div>
					{#if $collabState.taskId}
						<div class="mt-1 font-mono text-[10px] text-slate-500 dark:text-slate-400">
							任务 {$collabState.taskId.slice(0, 8)} · {$collabState.overallProgress}%
						</div>
					{/if}
				</div>
			</div>
		</header>

		<div class="mt-6 grid gap-6 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)]">
			<section
				class="rounded-[24px] border border-slate-200/90 bg-slate-50/70 p-5 dark:border-white/10 dark:bg-white/[0.035] md:p-6"
			>
				<div
					class="grid grid-cols-2 rounded-2xl bg-slate-200/70 p-1 dark:bg-black/20"
					role="tablist"
					aria-label="文本处理功能"
				>
					<button
						type="button"
						role="tab"
						class="rounded-xl px-3 py-2.5 text-sm font-medium transition {mode === 'classification'
							? 'bg-white text-slate-950 shadow-sm dark:bg-slate-700 dark:text-white'
							: 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white'}"
						disabled={busy}
						on:click={() => (mode = 'classification')}
						aria-selected={mode === 'classification'}
					>
						新闻主题分类
					</button>
					<button
						type="button"
						role="tab"
						class="rounded-xl px-3 py-2.5 text-sm font-medium transition {mode === 'embeddings'
							? 'bg-white text-slate-950 shadow-sm dark:bg-slate-700 dark:text-white'
							: 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white'}"
						disabled={busy}
						on:click={() => (mode = 'embeddings')}
						aria-selected={mode === 'embeddings'}
					>
						语义向量
					</button>
				</div>

				<label
					for="bert-input"
					class="mt-6 block text-sm font-semibold text-slate-800 dark:text-slate-100"
				>
					输入文本
				</label>
				<textarea
					id="bert-input"
					bind:value={text}
					rows="10"
					maxlength="16384"
					class="mt-2 w-full resize-y rounded-2xl border border-slate-200 bg-white px-4 py-3 text-[15px] leading-6 text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-sky-400 focus:ring-4 focus:ring-sky-100 dark:border-white/10 dark:bg-[#0B1220] dark:text-white dark:focus:border-sky-400 dark:focus:ring-sky-400/10"
					placeholder="输入一段中文或英文文本"
				></textarea>

				<div
					class="mt-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400"
				>
					<span
						>{mode === 'classification'
							? '分类标签：国际、体育、商业、科技'
							: '输出文本嵌入向量'}</span
					>
					<span class="font-mono">{text.length} / 16384</span>
				</div>

				<button
					type="button"
					class="mt-5 flex w-full items-center justify-center rounded-2xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-sky-700 focus:outline-none focus:ring-4 focus:ring-sky-200 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400 dark:focus:ring-sky-400/20"
					on:click={run}
					disabled={busy || $collabModelReleasing || catalogLoading || !bertEntry}
				>
					{busy
						? `正在${bertReady ? '计算' : '准备模型'}`
						: mode === 'classification'
							? '开始分类'
							: '生成向量'}
				</button>

				{#if catalogLoading}
					<p class="mt-3 text-xs text-slate-500">正在读取正式模型目录…</p>
				{:else if !bertEntry}
					<p class="mt-3 text-xs font-medium text-amber-700 dark:text-amber-300">
						当前调度服务没有可用的编码模型。
					</p>
				{/if}
			</section>

			<section
				class="min-h-[500px] rounded-[24px] border border-slate-200/90 bg-white p-5 dark:border-white/10 dark:bg-[#0E1623] md:p-6"
			>
				<div class="flex items-center justify-between gap-3">
					<div>
						<div class="font-mono text-[10px] uppercase tracking-[0.2em] text-slate-400">
							Result
						</div>
						<h2 class="mt-1 text-lg font-semibold text-slate-900 dark:text-white">
							{mode === 'classification' ? '主题判断' : '向量信号'}
						</h2>
					</div>
					<span
						class="rounded-full bg-slate-100 px-2.5 py-1 font-mono text-[10px] text-slate-500 dark:bg-white/[0.06] dark:text-slate-300"
					>
						{bertEntry?.model_type ?? '编码模型'}
					</span>
				</div>

				{#if error}
					<div
						class="mt-6 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm leading-6 text-red-700 dark:border-red-400/20 dark:bg-red-400/10 dark:text-red-200"
					>
						{error}
					</div>
				{:else if classification}
					<div class="mt-7">
						<div
							class="flex items-end justify-between border-b border-slate-200 pb-5 dark:border-white/10"
						>
							<div>
								<div
									class="text-4xl font-semibold tracking-[-0.04em] text-slate-950 dark:text-white"
								>
									{labelNames[classification.label] ?? classification.label}
								</div>
								<div class="mt-1 font-mono text-xs text-slate-400">{classification.label}</div>
							</div>
							<div class="text-right">
								<div
									class="font-mono text-3xl font-semibold text-emerald-600 dark:text-emerald-300"
								>
									{(classification.confidence * 100).toFixed(1)}%
								</div>
								<div class="text-xs text-slate-400">置信度</div>
							</div>
						</div>

						<div class="mt-6 space-y-4">
							{#each orderedScores as score}
								<div>
									<div
										class="mb-1.5 flex justify-between text-sm text-slate-700 dark:text-slate-200"
									>
										<span
											>{labelNames[score.label] ?? score.label}
											<span class="font-mono text-[10px] text-slate-400">{score.label}</span></span
										>
										<span class="font-mono">{(score.probability * 100).toFixed(2)}%</span>
									</div>
									<div class="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-white/[0.06]">
										<div
											class="h-full rounded-full bg-gradient-to-r from-sky-500 to-emerald-400"
											style={`width: ${Math.max(score.probability * 100, 1)}%`}
										></div>
									</div>
								</div>
							{/each}
						</div>

						<div class="mt-7 grid grid-cols-2 gap-3 text-xs">
							<div class="rounded-2xl bg-slate-50 p-3 dark:bg-white/[0.04]">
								<div class="text-slate-400">边端耗时</div>
								<div class="mt-1 font-mono text-slate-800 dark:text-slate-100">
									{classification.edge_latency_ms.toFixed(2)} ms
								</div>
							</div>
							<div class="rounded-2xl bg-slate-50 p-3 dark:bg-white/[0.04]">
								<div class="text-slate-400">云端耗时</div>
								<div class="mt-1 font-mono text-slate-800 dark:text-slate-100">
									{classification.cloud_latency_ms.toFixed(2)} ms
								</div>
							</div>
						</div>
					</div>
				{:else if embeddingResponse}
					<div class="mt-7">
						<div class="grid grid-cols-3 gap-3">
							<div class="rounded-2xl bg-slate-50 p-3 dark:bg-white/[0.04]">
								<div class="text-xs text-slate-400">维度</div>
								<div class="mt-1 font-mono text-xl font-semibold dark:text-white">
									{embedding.length}
								</div>
							</div>
							<div class="rounded-2xl bg-slate-50 p-3 dark:bg-white/[0.04]">
								<div class="text-xs text-slate-400">L2 范数</div>
								<div class="mt-1 font-mono text-xl font-semibold dark:text-white">
									{vectorNorm.toFixed(3)}
								</div>
							</div>
							<div class="rounded-2xl bg-slate-50 p-3 dark:bg-white/[0.04]">
								<div class="text-xs text-slate-400">输入 token</div>
								<div class="mt-1 font-mono text-xl font-semibold dark:text-white">
									{embeddingResponse.usage.prompt_tokens}
								</div>
							</div>
						</div>

						<div
							class="mt-6 rounded-2xl border border-slate-200 bg-slate-950 p-4 dark:border-white/10"
						>
							<div
								class="flex h-40 items-center gap-[2px] overflow-hidden"
								aria-label={`${embeddingWidth} 维向量抽样信号图`}
							>
								{#each vectorBars as bar}
									<div class="flex h-full min-w-[2px] flex-1 items-center">
										<div
											class="w-full rounded-full {bar.value >= 0 ? 'bg-sky-400' : 'bg-emerald-400'}"
											style={`height: ${bar.height}%`}
										></div>
									</div>
								{/each}
							</div>
							<div
								class="mt-2 flex justify-between font-mono text-[9px] uppercase tracking-wider text-slate-500"
							>
								<span>每 8 维抽样</span><span>正值 / 负值</span>
							</div>
						</div>

						<div
							class="mt-5 max-h-40 overflow-auto rounded-2xl bg-slate-50 p-3 font-mono text-[10px] leading-5 text-slate-600 dark:bg-white/[0.04] dark:text-slate-300"
						>
							[{embedding.map((value) => value.toFixed(6)).join(', ')}]
						</div>
					</div>
				{:else}
					<div class="flex min-h-[390px] items-center justify-center text-center">
						<div class="max-w-xs">
							<div
								class="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-200 bg-slate-50 font-mono text-sm text-slate-400 dark:border-white/10 dark:bg-white/[0.04]"
							>
								{embeddingWidth}
							</div>
							<p class="mt-4 text-sm leading-6 text-slate-500 dark:text-slate-400">
								{busy
									? $collabState.message || '正在准备模型与计算结果…'
									: '输入英文文本并运行，结果会显示在这里。'}
							</p>
						</div>
					</div>
				{/if}
			</section>
		</div>
	</div>
</div>
