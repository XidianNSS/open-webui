import { describe, expect, it } from 'vitest';

import {
	filterRuntimeModelsByCapability,
	findScheduleModelEntry,
	modelSupportsCapability,
	type ScheduleModelCatalogEntry
} from './collab';

const catalog: ScheduleModelCatalogEntry[] = [
	{
		model_type: 'Llama-3.2-3b',
		runtime_model_type: 'Llama-3.2-3B',
		architecture: 'llama',
		capability: 'generation',
		capabilities: ['generation'],
		deployment_mode: 'standard',
		strategy_kind: 'algorithm'
	},
	{
		model_type: 'BERT-Base-Uncased',
		runtime_model_type: 'BERT-Base-Uncased',
		architecture: 'bert',
		capability: 'embeddings',
		capabilities: ['embeddings', 'text_classification'],
		deployment_mode: 'encrypted',
		strategy_kind: 'fixed_bert_encoder'
	}
];

describe('ModelSplit scheduler catalog', () => {
	it('matches both scheduler and runtime model names without case sensitivity', () => {
		expect(findScheduleModelEntry(catalog, 'llama-3.2-3B')?.model_type).toBe('Llama-3.2-3b');
		expect(findScheduleModelEntry(catalog, 'bert-base-uncased')?.architecture).toBe('bert');
	});

	it('fails closed for a runtime-only model', () => {
		expect(findScheduleModelEntry(catalog, 'DeepSeek-R1-Distill-Qwen-1.5B')).toBeNull();
	});

	it('keeps generation models out of the BERT workspace and BERT out of chat', () => {
		const runtimeModels = [
			{ id: 'Llama-3.2-3B' },
			{ id: 'BERT-Base-Uncased' },
			{ id: 'DeepSeek-R1-Distill-Qwen-1.5B' }
		];

		expect(filterRuntimeModelsByCapability(runtimeModels, catalog, 'generation')).toEqual([
			{ id: 'Llama-3.2-3B' }
		]);
		expect(modelSupportsCapability(catalog[1], 'text_classification')).toBe(true);
		expect(modelSupportsCapability(catalog[0], 'embeddings')).toBe(false);
	});
});
