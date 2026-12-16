// @uni/pi-agent — locally buildable vendoring of the pi agent stack.
//
// - `./agent`: adapted agent loop from `packages/agent` (@earendil-works/pi-agent-core 1.5.2)
// - `./ai`:    lightweight model layer extracted from @earendil-works/pi-ai 1.5.2
// - `./schema`: complete vendored @earendil-works/pi-schema 1.5.2 (zero-dependency JSON Schema validation)
//
// The root entry re-exports the integrated agent surface plus the ai essentials the
// agent runtime and adapters need. Note on ThinkingLevel: the root export is the
// agent-loop level ("off" | "minimal" | ... ); pi-ai's catalog-facing
// ThinkingLevel (without "off") stays available as ModelThinkingLevel.
export * from "./agent/index.js";

export {
	// streaming runtime
	EventStream,
	AssistantMessageEventStream,
	createAssistantMessageEventStream,
	ToolCallArgumentsStream,
	// transcript helpers
	createInitialSystemMessage,
	normalizeContext,
	getCurrentTools,
	getCurrentSystemMessage,
	getCurrentSystemPrompt,
	toToolDeclaration,
	getToolStateChanges,
	// tool argument validation
	validateToolArguments,
	validateToolCall,
	// partial JSON salvage
	parseToolCallArguments,
	parseStreamingJson,
	// request identity
	mergeClientIdentity,
	PI_ATTRIBUTION,
	// text helpers
	contentText,
	getSystemMessageText,
	// transcript comparison
	declarationsEqual,
	// typebox compat re-export
	Type,
} from "./ai/index.js";

export type {
	// messages
	Message,
	SystemMessage,
	UserMessage,
	AssistantMessage,
	ToolResultMessage,
	AssistantMessageEvent,
	AssistantMessageDiagnostic,
	TextContent,
	ThinkingContent,
	ImageContent,
	ToolCall,
	Tool,
	ToolReference,
	Context,
	TranscriptContext,
	Usage,
	StopReason,
	// models
	Model,
	BaseModel,
	AnyModel,
	ModelType,
	ModelInputModality,
	ModelThinkingLevel,
	ThinkingLevelMap,
	CacheRetention,
	ModelCost,
	ModelCostRates,
	ModelCostTier,
	ModelInputLimits,
	ModelImageInputLimits,
	ModelImageResizeOptions,
	ModelPromptCache,
	// request options
	SimpleStreamOptions,
	StreamOptions,
	StreamFunction,
	ProviderRequestOptions,
	ApiStreamOptions,
	Transport,
	ThinkingBudgets,
	DeferredHandle,
	TelemetrySpan,
	// identity
	ClientIdentity,
	ClientAttribution,
	UserAgentMode,
	// JSON helpers
	JsonValue,
	JsonObject,
	JsonRepresentation,
	// typebox compat re-export
	Static,
	TSchema,
} from "./ai/index.js";
