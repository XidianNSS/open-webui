# ModelSplit collaboration changes, 2026-11-11

The deployed sources were preserved and replayed on the GitHub `modelsplit`
baseline. Application files are identical to the validated deployment; node
configuration, production data, weights and generated build assets are excluded.

## Behavior

- Navigation, creating/viewing a chat and selecting a model do not automatically
  reload model weights. Explicit preparation or an inference action checks and
  prepares resources. Healthy matching model/session/task/bindings can be reused;
  changing models requires confirmation and active requests prevent switching.
- HTTP origins use IndexedDB leases with ownership/expiry checks; late responses
  cannot assert readiness after a preparation/session change. Error states remain
  visible, and a refreshed page can recover a matching completed task.
- Ordinary `standard` strategies can reuse healthy slots without encrypted peer
  confirmation. Encrypted/unknown strategies retain strict confirmation checks.
- BERT stays in its workbench rather than the chat model selector. Workbench
  readiness must refer to BERT itself, and built routes are checked separately.
- When both automatic title and tag tasks are requested and enabled, one awaited
  model completion produces both fields. Existing full prompts/history windows
  and custom model/settings are retained; no new input compression is applied.
  Single/disabled task behavior remains, and failures do not dispatch extra model
  retries. The combined request uses the existing title task budget; normal chat
  retains the runtime's default 512-token budget.
- Answer/title/tag work retains the existing shared generation lifecycle and
  switching protection. No early release of the model or independent completion
  state was introduced.

## Validation and deployment boundary

The frontend's 34 Vitest regressions and isolated Chromium checks passed, including
BERT filtering/workbench, cancellation and cross-tab lease cases. The metadata
handler's 16 isolated backend tests and real staged module import checks passed.
A public short-dialogue test using the existing DeepSeek cross-host runtime made
one real completion and produced both title and tags; persistence was isolated
from production chats. This is not a latency comparison or acceptance for every
model's metadata quality. Long prompts may still have substantial Prefill cost.

These changes do not require model training or new GPU adaptation. Preserve each
node's own env, backend API address and database. Build/deploy with the existing
deployment instructions and verify that the active SPA includes the BERT route.
Production application services were subsequently stopped at the user's request;
publishing source does not restart them.
