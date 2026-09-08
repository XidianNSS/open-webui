import { WEBUI_API_BASE_URL, WEBUI_BASE_URL } from '$lib/constants';

export interface BertEmbeddingResponse {
	object: 'list';
	data: Array<{
		object: 'embedding';
		embedding: number[];
		index: number;
	}>;
	model: string;
	usage: {
		prompt_tokens: number;
		total_tokens: number;
	};
}

export interface BertClassificationScore {
	label_id: number;
	label: string;
	probability: number;
}

export interface BertClassificationResponse {
	request_id: string;
	model_name: string;
	label: string;
	label_id: number;
	confidence: number;
	logits: number[];
	probabilities: number[];
	scores: BertClassificationScore[];
	edge_latency_ms: number;
	cloud_latency_ms: number;
	classification_head_fingerprint?: string;
	encoder_model_fingerprint?: string | null;
	tokenizer_fingerprint?: string | null;
}

const parseResponse = async <T>(response: Response, fallback: string): Promise<T> => {
	let payload: any = null;
	try {
		payload = await response.json();
	} catch {
		// The caller still gets a useful status-aware error below.
	}

	if (!response.ok) {
		throw new Error(payload?.detail || payload?.message || fallback);
	}
	return payload as T;
};

export const createBertEmbedding = async (
	token: string,
	text: string,
	model = 'BERT-Base-Uncased',
	signal?: AbortSignal
): Promise<BertEmbeddingResponse> => {
	const response = await fetch(`${WEBUI_API_BASE_URL}/embeddings`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({ model, input: text, encoding_format: 'float' }),
		signal
	});
	return parseResponse(response, 'BERT 向量生成失败');
};

export const classifyBertText = async (
	token: string,
	text: string,
	modelName = 'BERT-Base-Uncased',
	signal?: AbortSignal
): Promise<BertClassificationResponse> => {
	const response = await fetch(`${WEBUI_BASE_URL}/api/modelsplit/text-classification`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({ model_name: modelName, text }),
		signal
	});
	return parseResponse(response, 'BERT 文本分类失败');
};
