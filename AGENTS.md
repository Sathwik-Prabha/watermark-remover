# Agent ownership

- Agent 1 (UI/Canvas) exclusively owns `src/ui/**`, `src/components/**`, and `src/App.tsx`.
- Agent 2 (AI Engine) exclusively owns `src/engine/**` and `src/workers/**`.
- `src/types/engine.ts` is the locked shared contract. Neither agent may change it without explicit user approval.

Work inside your assigned paths. Coordinate changes to shared build configuration, bootstrap files, and dependencies with the task owner. The UI should use the engine through the shared contract. Worker messages and model details are internal to the engine.
