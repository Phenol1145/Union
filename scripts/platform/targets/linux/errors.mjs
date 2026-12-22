export class LinuxTargetError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`)
    this.name = 'LinuxTargetError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      details: this.details,
    }
  }
}

export function failLinux(code, message, details = {}) {
  throw new LinuxTargetError(code, message, details)
}

export function checkLinux(condition, code, message, details = {}) {
  if (!condition) {
    failLinux(code, message, details)
  }
}
