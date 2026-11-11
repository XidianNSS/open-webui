export interface RuntimeSlotSnapshot {
	slot_id: string;
	role: string;
	owner_session_id: string | null;
	owner_binding_id: string | null;
	task_id: string | null;
	model_type: string | null;
	process_state: string;
	model_state: string;
	slot_state: string;
	active_request_count: number;
	integrity_status: string;
	confirmation_status: string;
}

// A cached completed task alone does not prove that its weights are still allocated.
export const findReadyRuntimePair = (slots: RuntimeSlotSnapshot[], sessionId: string) => {
	const owned = slots.filter(
		(slot) =>
			slot.owner_session_id === sessionId &&
			slot.owner_binding_id &&
			slot.task_id &&
			slot.model_type &&
			slot.process_state === 'running' &&
			slot.model_state === 'ready' &&
			slot.slot_state === 'bound' &&
			slot.integrity_status === 'healthy' &&
			slot.confirmation_status === 'passed'
	);
	for (const edge of owned.filter((slot) => slot.role === 'edge')) {
		const cloud = owned.find(
			(slot) =>
				slot.role === 'cloud' &&
				slot.owner_binding_id === edge.owner_binding_id &&
				slot.task_id === edge.task_id &&
				slot.model_type?.toLowerCase() === edge.model_type?.toLowerCase()
		);
		if (cloud) return { edge, cloud };
	}
	return null;
};
