export class GandalfError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "GandalfError";
    this.code = code;
  }
}

export class ConfigError extends GandalfError {
  constructor(message: string) {
    super("CONFIG_INVALID", message);
    this.name = "ConfigError";
  }
}

export class PolicyError extends GandalfError {
  constructor(message: string) {
    super("POLICY_REJECTED", message);
    this.name = "PolicyError";
  }
}

export class BudgetError extends GandalfError {
  constructor(message: string) {
    super("BUDGET_EXCEEDED", message);
    this.name = "BudgetError";
  }
}

export class TimeoutError extends GandalfError {
  constructor(message: string) {
    super("TIMEOUT", message);
    this.name = "TimeoutError";
  }
}

export class LlmError extends GandalfError {
  constructor(message: string) {
    super("LLM_ERROR", message);
    this.name = "LlmError";
  }
}
