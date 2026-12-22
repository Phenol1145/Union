import { ContractError } from '@uni/platform-contracts'

export type SubpluginErrorCode =
  | 'INVALID_MANIFEST'
  | 'INCOMPATIBLE_API'
  | 'INCOMPATIBLE_VERSION'
  | 'MISSING_DEPENDENCY'
  | 'DEPENDENCY_CYCLE'
  | 'BOUNDARY_VIOLATION'
  | 'DUPLICATE_REGISTRATION'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'ACTIVATION_FAILED'
  | 'DISPOSE_FAILED'

export type SubpluginErrorPhase =
  | 'host'
  | 'manifest'
  | 'plan'
  | 'register'
  | 'load'
  | 'activate'
  | 'runtime'
  | 'deactivate'
  | 'dispose'

export interface SubpluginErrorOptions {
  readonly subpluginId?: string
  readonly phase: SubpluginErrorPhase
  readonly path: string
  readonly message: string
  readonly cause?: unknown
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{4,}\b/gi,
  /\b(?:access[_-]?token|auth[_-]?token|admin[_-]?token|management[_-]?token|api[_-]?key|secret|password|passwd|credential|authorization|session[_-]?id|private[_-]?key)\s*[:=]\s*['"]?[^\s'",;}{)\]]+/gi,
  /\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|pat|xox[baprs])-[A-Za-z0-9_-]{6,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
]

export function sanitizeMessage(raw: string): string {
  let clean = raw.replace(/[\x00-\x1f\x7f]+/g, ' ').trim()
  for (const pattern of SECRET_PATTERNS) {
    clean = clean.replace(pattern, '[REDACTED]')
  }
  if (clean.length > 200) {
    clean = clean.slice(0, 197) + '...'
  }
  return clean || '子插件运行时错误'
}

export class SubpluginError extends Error {
  readonly code: SubpluginErrorCode
  readonly subpluginId?: string
  readonly phase: SubpluginErrorPhase
  readonly path: string
  readonly details: Readonly<{
    readonly path: string
    readonly phase: SubpluginErrorPhase
    readonly subpluginId?: string
  }>

  constructor(code: SubpluginErrorCode, options: SubpluginErrorOptions) {
    const safeMessage = sanitizeMessage(options.message)
    const location = options.subpluginId
      ? `${options.subpluginId}@${options.path}`
      : options.path
    super(`${safeMessage} (${location})`, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'SubpluginError'
    this.code = code
    this.subpluginId = options.subpluginId
    this.phase = options.phase
    this.path = options.path
    this.details = Object.freeze({
      path: options.path,
      phase: options.phase,
      ...(options.subpluginId !== undefined ? { subpluginId: options.subpluginId } : {}),
    })
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      subpluginId: this.subpluginId,
      phase: this.phase,
      path: this.path,
      message: this.message,
      details: this.details,
    }
  }
}

export function wrapSubpluginError(
  code: SubpluginErrorCode,
  context: {
    readonly subpluginId?: string
    readonly phase: SubpluginErrorPhase
    readonly path: string
    readonly fallbackMessage: string
  },
  error: unknown,
): SubpluginError {
  if (error instanceof SubpluginError) {
    return error
  }
  if (error instanceof ContractError) {
    const mapped: SubpluginErrorCode =
      error.code === 'FORBIDDEN' || error.code === 'UNAUTHORIZED' ? 'FORBIDDEN'
        : error.code === 'NOT_FOUND' || error.code === 'METHOD_NOT_FOUND' ? 'NOT_FOUND'
          : error.code === 'CONFLICT' ? 'CONFLICT'
            : code
    return new SubpluginError(mapped, {
      subpluginId: context.subpluginId,
      phase: context.phase,
      path: error.path || context.path,
      message: error.message,
      cause: error,
    })
  }
  const detail = error instanceof Error && error.message
    ? `${context.fallbackMessage}: ${sanitizeMessage(error.message)}`
    : context.fallbackMessage
  return new SubpluginError(code, {
    subpluginId: context.subpluginId,
    phase: context.phase,
    path: context.path,
    message: detail,
    cause: error,
  })
}
