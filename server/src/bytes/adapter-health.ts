import type { AdapterHealthStatus } from "../constants";

export const LATENCY_UNIT = "ms";

/** Field names follow the check object of draft-inadarei-api-health-check-06. */
export interface AdapterHealth {
  readonly status: AdapterHealthStatus;
  readonly output?: string;
  readonly observedValue?: number;
  readonly observedUnit?: typeof LATENCY_UNIT;
  readonly time: string;
}

/**
 * What every port's adapter carries besides the port's own methods.
 * `capabilities` is a plain list so it can be read before any connection opens.
 */
export interface Adapter<Capability extends string = never> {
  readonly capabilities: readonly Capability[];
  health(): Promise<AdapterHealth>;
}

const DEFAULT_TIMEOUT_MS = 2_000;

/** Never the probe's own error text: a driver error can carry a connection string. */
const FAILURE_OUTPUT = {
  error: "probe failed",
  timeout: "probe timed out",
} as const;

type FailureOutput = (typeof FAILURE_OUTPUT)[keyof typeof FAILURE_OUTPUT];

export interface HealthCheckOptions {
  readonly timeoutMs?: number;
}

/** Resolves to the failure output, or `undefined` when the probe succeeded in time. */
function runProbe(
  probe: () => Promise<unknown>,
  timeoutMs: number,
): Promise<FailureOutput | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<FailureOutput>((resolve) => {
    timer = setTimeout(() => resolve(FAILURE_OUTPUT.timeout), timeoutMs);
  });
  const settled = Promise.resolve()
    .then(probe)
    .then(
      () => undefined,
      () => FAILURE_OUTPUT.error,
    );
  return Promise.race([settled, timeout]).finally(() => clearTimeout(timer));
}

export async function checkHealth(
  probe: () => Promise<unknown>,
  { timeoutMs = DEFAULT_TIMEOUT_MS }: HealthCheckOptions = {},
): Promise<AdapterHealth> {
  const started = performance.now();
  const failure = await runProbe(probe, timeoutMs);
  return {
    status: failure === undefined ? "pass" : "fail",
    output: failure,
    observedValue: Math.round(performance.now() - started),
    observedUnit: LATENCY_UNIT,
    time: new Date().toISOString(),
  };
}
