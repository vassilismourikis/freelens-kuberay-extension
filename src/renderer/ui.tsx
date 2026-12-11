export const unknown = "unknown";

export const fmt = (ms?: number) => (ms ? new Date(ms).toISOString().replace("T", " ").replace("Z", " UTC") : unknown);

const statusTones: Record<string, string | undefined> = {
  ALIVE: "good",
  RUNNING: "good",
  SUCCEEDED: "good",
  HEALTHY: "good",
  PENDING: "wait",
  STARTING: "wait",
  FAILED: "bad",
  DEAD: "bad",
  UNHEALTHY: "bad",
};

export function Status({ value }: { value?: string }) {
  return (
    <span className="ray-status" data-tone={value && statusTones[value.toUpperCase()]}>
      {value ?? unknown}
    </span>
  );
}
