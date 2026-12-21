export type ErrorCode =
  | "missing"
  | "expired"
  | "reused"
  | "stale_cart"
  | "high_value_unconfirmed"
  | "restaurant_closed"
  | "allergen_blocked"
  | "diet_blocked"
  | "budget_exceeded"
  | "restaurant_mismatch"
  | "not_cancellable"
  | "not_found"
  | "invalid_input";

export class DomainError extends Error {
  code: ErrorCode;
  details: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.details = details;
  }
  toPayload() {
    return { code: this.code, message: this.message, ...this.details };
  }
}

export function errorPayload(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
  return { error: { code, message, ...details } };
}
