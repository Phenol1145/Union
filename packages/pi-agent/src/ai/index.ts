// Lightweight model layer vendored from @earendil-works/pi-ai (src/utils + types +
// provider compat/model schemas). Provider API implementations, model catalogs,
// OAuth, and the heavy `Models` registry are intentionally excluded; agent
// consumers only need the types, the event stream, and the transcript helpers.
export * from "./compat-schema.js";
export * from "./diagnostics.js";
export * from "./event-stream.js";
export * from "./identity.js";
export * from "./json-parse.js";
export * from "./model-schema.js";
export * from "./streaming-json.js";
export { contentText, getSystemMessageText, renderSystemMessageUpdate } from "./text.js";
export * from "./transcript.js";
export * from "./types.js";
export * from "./validation.js";
export { PI_AI_VERSION } from "./version.js";
// TypeBox builders (upstream pi-agent-core depended on `typebox` for tool
// parameter schemas; re-exported here so tools can keep using `Type.Object`).
export { Type } from "typebox";
export type { Static, TSchema } from "typebox";
