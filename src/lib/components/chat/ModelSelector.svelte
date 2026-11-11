<script lang="ts">
	import { models, showSettings, settings, user, mobile, config } from '$lib/stores';
	import { onMount, tick, getContext, createEventDispatcher } from 'svelte';
	import { toast } from 'svelte-sonner';
	import Selector from './ModelSelector/Selector.svelte';
	import { filterRuntimeModelsByCapability, scheduleModelCatalog } from '$lib/stores/collab';
	import Tooltip from '../common/Tooltip.svelte';

	import { updateUserSettings } from '$lib/apis/users';
	const i18n = getContext('i18n');
	const dispatch = createEventDispatcher();

	export let selectedModels = [''];
	export let disabled = false;

	export let showSetDefault = true;

	// Hover/settings refreshes may populate the shared store with encoder models.
	// Keep the chat picker generation-only at its rendering boundary.
	$: chatModels = filterRuntimeModelsByCapability($models, $scheduleModelCatalog, 'generation');

	const saveDefaultModel = async () => {
		const hasEmptyModel = selectedModels.filter((it) => it === '');
		if (hasEmptyModel.length) {
			toast.error($i18n.t('Choose a model before saving...'));
			return;
		}
		settings.set({ ...$settings, models: selectedModels });
		await updateUserSettings(localStorage.token, { ui: $settings });

		toast.success($i18n.t('Default model updated'));
	};

	const pinModelHandler = async (modelId) => {
		let pinnedModels = $settings?.pinnedModels ?? [];

		if (pinnedModels.includes(modelId)) {
			pinnedModels = pinnedModels.filter((id) => id !== modelId);
		} else {
			pinnedModels = [...new Set([...pinnedModels, modelId])];
		}

		settings.set({ ...$settings, pinnedModels: pinnedModels });
		await updateUserSettings(localStorage.token, { ui: $settings });
	};

	const handleSelectorModelSelected = (selectedModelIdx: number, event: CustomEvent) => {
		const { value, item, model } = event.detail;

		selectedModels[selectedModelIdx] = value;
		selectedModels = [...selectedModels];

		console.log('outer modelSelected', { selectedModelIdx, value });
		dispatch('modelSelected', {
			index: selectedModelIdx,
			value,
			item,
			model,
			selectedModels: [...selectedModels]
		});
	};

	function handleModelSelected(event: CustomEvent, selectedModelIdx: number) {
		const { value, item, model } = event.detail || {};

		const nextSelectedModels = [...selectedModels];
		nextSelectedModels[selectedModelIdx] = value;

		selectedModels = nextSelectedModels;

		dispatch('modelSelected', {
			index: selectedModelIdx,
			value,
			item,
			model,
			selectedModels: nextSelectedModels
		});
	}

	$: if (selectedModels.length > 0 && $scheduleModelCatalog.length > 0) {
		const _selectedModels = selectedModels.map((model) =>
			chatModels.map((m) => m.id).includes(model) ? model : ''
		);

		if (JSON.stringify(_selectedModels) !== JSON.stringify(selectedModels)) {
			selectedModels = _selectedModels;
		}
	}
</script>

<div class="flex flex-col w-full items-start">
	{#each selectedModels as selectedModel, selectedModelIdx}
		<div class="flex w-full max-w-fit">
			<div class="overflow-hidden w-full">
				<div class="max-w-full {($settings?.highContrastMode ?? false) ? 'm-1' : 'mr-1'}">
					<Selector
						id={`${selectedModelIdx}`}
						placeholder={$i18n.t('Select a model')}
						items={chatModels.map((model) => ({
							value: model.id,
							label: model.name,
							model: model
						}))}
						{pinModelHandler}
						bind:value={selectedModel}
						on:modelSelected={(event) => handleSelectorModelSelected(selectedModelIdx, event)}
					/>
				</div>
			</div>

			{#if $user?.role === 'admin' || ($user?.permissions?.chat?.multiple_models ?? true)}
				{#if selectedModelIdx === 0}
					<!-- 已临时禁用 Add Model 入口 -->
				{:else}
					<div
						class="self-center mx-1 disabled:text-gray-600 disabled:hover:text-gray-600 -translate-y-[0.5px]"
					>
						<Tooltip content={$i18n.t('Remove Model')}>
							<button
								{disabled}
								on:click={() => {
									selectedModels.splice(selectedModelIdx, 1);
									selectedModels = selectedModels;
								}}
								aria-label="Remove Model"
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									fill="none"
									viewBox="0 0 24 24"
									stroke-width="2"
									stroke="currentColor"
									class="size-3"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d="M19.5 12h-15" />
								</svg>
							</button>
						</Tooltip>
					</div>
				{/if}
			{/if}
		</div>
	{/each}
</div>

{#if showSetDefault}
	<div
		class="ml-2 shrink-0 whitespace-nowrap text-[0.7rem] text-gray-600 dark:text-gray-400 font-primary self-center"
	>
		<button on:click={saveDefaultModel}> {$i18n.t('Set as default')}</button>
	</div>
{/if}
