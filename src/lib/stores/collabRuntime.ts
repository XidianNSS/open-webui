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
	last_error?: string | null;
}

export const findIncompleteReleaseTaskId = (slots: RuntimeSlotSnapshot[], sessionId: string) => {
	const owned = slots.filter((slot) => slot.owner_session_id === sessionId);
	const edge = owned.find((slot) => slot.role === 'edge' && slot.task_id && slot.owner_binding_id);
	if (!edge) return null;
	const cloud = owned.find((slot) => slot.role === 'cloud' &&
		slot.task_id === edge.task_id && slot.owner_binding_id === edge.owner_binding_id);
	if (!cloud) return null;
	return [edge, cloud].some((slot) => slot.last_error === 'manual_release_incomplete') ? edge.task_id : null;
};

// A cached completed task alone does not prove that its weights are still allocated.
export const findReadyRuntimePair = (
	slots: RuntimeSlotSnapshot[],
	sessionId: string,
	options: { allowPendingConfirmation?: boolean } = {}
) => {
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
			(slot.confirmation_status === 'passed' ||
				(options.allowPendingConfirmation &&
					['pending', 'none'].includes(slot.confirmation_status)))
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

// Ordinary weights skip the encrypted-runtime confirmation protocol. Only the
// authenticated strategy for this task can establish that this is intentional.
export const runtimeConfirmationSatisfied = (
	pair: NonNullable<ReturnType<typeof findReadyRuntimePair>>,
	decision: { deployment_mode?: string | null }
) =>
	[pair.edge, pair.cloud].every((slot) => slot.confirmation_status === 'passed') ||
	(decision.deployment_mode === 'standard' &&
		[pair.edge, pair.cloud].every((slot) =>
			['passed', 'pending', 'none'].includes(slot.confirmation_status)
		));
