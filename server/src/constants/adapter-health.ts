export const ADAPTER_HEALTH_STATUSES = ["pass", "warn", "fail"] as const;

export type AdapterHealthStatus = (typeof ADAPTER_HEALTH_STATUSES)[number];

export const ADAPTER_HEALTH_STATUS = {
  pass: "pass",
  warn: "warn",
  fail: "fail",
} as const satisfies Record<string, AdapterHealthStatus>;
