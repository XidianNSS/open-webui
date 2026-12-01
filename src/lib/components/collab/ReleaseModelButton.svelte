<script lang="ts">
	import { toast } from 'svelte-sonner';
	import {
		collabModelReleasing,
		collabReleaseRetryTaskId,
		collabState,
		releaseCollabModel
	} from '$lib/stores/collab';

	export let disabled = false;

	const release = async () => {
		try {
			await releaseCollabModel();
			toast.success('边端和云端模型已释放');
		} catch (error) {
			toast.error(error instanceof Error ? error.message : '释放模型失败，请稍后重试');
		}
	};
</script>

{#if $collabReleaseRetryTaskId || ($collabState.phase === 'ready' && $collabState.taskId)}
	<button
		type="button"
		class="shrink-0 rounded-lg px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-300 dark:hover:bg-white/10"
		disabled={disabled || $collabModelReleasing}
		on:click={release}
	>
		{$collabModelReleasing ? '正在释放…' : $collabReleaseRetryTaskId ? '重试释放' : '释放模型'}
	</button>
{/if}
