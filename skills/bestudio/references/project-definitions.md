# Model and Flow definitions

Use this reference only when the task changes a model or Flow. Prefer valid examples already present in the project; `bestudio validate` is the final structural check.

## Models

- Store each model in `models/<model-folder>/model.json`.
- `modelName` is required, starts with an uppercase letter, and contains only letters and numbers.
- The folder name must match `modelName` case-insensitively. For example, `ShortsProject` belongs in `models/shortsproject/` under the current validator.
- `fields` must be a non-empty array. Each field needs `name`, `type`, and a `rules` array (which can be empty).
- Supported field types are `string`, `number`, `boolean`, `date`, `object`, `array`, and `objectId`.
- Indexes are optional; each index needs a non-empty `fields` array.

## Flows

- Store each Flow in `flows/<flow-id>/flow.json`.
- The root object needs a non-empty `entry` node ID and a `nodes` object. The entry value must be a key in `nodes`.
- Each node’s `id` must match its key. `nodeName` must be unique within the Flow and match `/^[a-zA-Z][a-zA-Z0-9_]*$/`.
- Supported node types are `trigger`, `action`, `if`, `switch`, `loop`, `parallel`, `retry`, `delay`, `subflow`, and `human`.
- A node transition uses an object such as `"next": { "nodeId": "saveProject" }`; the referenced node must exist.
- An `action` needs non-empty code using the `(ctx, input)` signature. The Flow runtime exposes model operations through `ctx.models`.
- An `if` node needs a non-empty `condition` and a valid `then` reference; `else` is optional.

For less common node types, inspect a working project example and the detailed errors from `bestudio validate`. Do not infer runtime behavior from structural validity alone.
