import {
  actor,
  cluster,
  envelope,
  event,
  kubeJob,
  metadata,
  nodeSummary,
  num,
  obj,
  pod,
  rayJob,
  rayNode,
  replicas,
  rows,
  str,
  task,
  time,
} from "./schema";
import type { Cluster, Fields, Pod } from "./schema";

export type Read = (path: string, signal: AbortSignal) => Promise<unknown>;
class HttpError extends Error {
  constructor(readonly status: number) {
    super(
      status === 403 || status === 401
        ? "Access denied (HTTP " + status + ")"
        : status === 404
          ? "Resource or endpoint unavailable (HTTP 404)"
          : "HTTP " + status,
    );
  }
}
const maxBytes = 8 * 1024 * 1024;
async function readClusterBody(path: string, parent: AbortSignal, accept: string) {
  const request = new AbortController();
  const signal = AbortSignal.any([parent, request.signal]);
  const timer = setTimeout(() => request.abort(), 12000);
  try {
    const response = await fetch("/api-kube" + path, {
      method: "GET",
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      signal,
      headers: { Accept: accept },
    });
    if (!response.ok) throw new HttpError(response.status);
    if (!response.body || Number(response.headers.get("content-length")) > maxBytes)
      throw Error("Response unavailable or exceeds 8 MiB");
    const reader = response.body.getReader(),
      chunks: string[] = [],
      decoder = new TextDecoder();
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) throw Error("Response exceeds 8 MiB");
      chunks.push(decoder.decode(part.value, { stream: true }));
    }
    return chunks.join("") + decoder.decode();
  } catch (e) {
    if (parent.aborted) throw parent.reason;
    if (request.signal.aborted) throw Error("Timed out after 12 seconds");
    // Discard native fetch errors, which may contain a URL.
    if (e instanceof TypeError) throw Error("Connection unavailable");
    throw e;
  } finally {
    clearTimeout(timer);
    request.abort();
  }
}
export const readCluster: Read = async (path, signal) => {
  const body = await readClusterBody(path, signal, "application/json");
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw Error("Unexpected response format");
  }
};
export type Source<T> = { items: T[]; issue?: string };
const empty = <T>(issue: string): Source<T> => ({ items: [], issue });
async function protect<T>(work: () => Promise<Source<T>>, signal: AbortSignal): Promise<Source<T>> {
  try {
    return await work();
  } catch (e) {
    signal.throwIfAborted();
    return empty(e instanceof Error ? e.message : "Source unavailable");
  }
}
export const segment = (v: string) => {
  if (!v || v === "." || v === ".." || v.includes("/")) throw Error("Invalid resource name");
  return encodeURIComponent(v);
};
const nsPath = (ns: string) => "/namespaces/" + segment(ns);
const rayBase = "/apis/ray.io/";
async function list<T>(
  read: Read,
  path: string,
  signal: AbortSignal,
  project: (r: Fields) => T[],
  query: Record<string, string> = {},
): Promise<Source<T>> {
  const items: T[] = [],
    params = new URLSearchParams({ ...query, limit: "200" });
  for (let page = 0; page < 5; page++) {
    signal.throwIfAborted();
    let response: Fields;
    try {
      response = obj(await read(path + "?" + params, signal));
    } catch (e) {
      signal.throwIfAborted();
      if (page === 0) throw e;
      return { items, issue: "Partial list · " + (e instanceof Error ? e.message : "next page unavailable") };
    }
    items.push(...rows(response.items).flatMap(project));
    const next = str(obj(response.metadata).continue);
    if (!next) return { items };
    params.set("continue", next);
  }
  return { items, issue: "Partial list (1,000 resource limit)" };
}
export function discover(read: Read, ns: string, known: string[], signal: AbortSignal) {
  const inNamespace = async (n: string) => {
    const versioned = (version: string) =>
      list(read, rayBase + version + (n ? nsPath(n) : "") + "/rayclusters", signal, (r) => [
        cluster({ ...r, apiVersion: "ray.io/" + version }),
      ]);
    try {
      return await versioned("v1");
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return versioned("v1alpha1");
      throw e;
    }
  };
  return protect(async () => {
    try {
      return await inNamespace(ns);
    } catch (e) {
      if (ns || !(e instanceof HttpError) || e.status !== 403) throw e;
      const result: Source<Cluster> = { items: [] },
        issues: string[] = [];
      const namespaces = [...new Set(known)];
      if (!namespaces.length) return empty<Cluster>("Cluster-wide list denied. Enter an accessible namespace.");
      // Keep namespace-scoped reads bounded even for a very large catalog.
      for (const n of namespaces.slice(0, 32)) {
        const part = await protect(() => inNamespace(n), signal);
        result.items.push(...part.items);
        if (part.issue) issues.push(n + " — " + part.issue);
      }
      if (namespaces.length > 32) issues.push("First 32 namespaces checked. Enter a namespace to search another.");
      if (issues.length) result.issue = issues.join(" · ");
      return result;
    }
  }, signal);
}
export function belongs(p: ReturnType<typeof pod>, c: Cluster) {
  return (
    p.ns === c.ns &&
    p.labels["ray.io/cluster"] === c.name &&
    ["head", "worker"].includes(p.labels["ray.io/node-type"]) &&
    (!p.owner || p.owner === c.uid) &&
    !(c.created && p.created && p.created < c.created)
  );
}
export function dashboard(services: Fields[], c: Cluster): string {
  const matches = services.filter((s) => {
    const m = metadata(s),
      spec = obj(s.spec),
      selector = obj(spec.selector);
    if (m.ns !== c.ns || (m.owner && m.owner !== c.uid) || spec.type === "ExternalName") return false;
    if (
      (selector["ray.io/cluster"] && selector["ray.io/cluster"] !== c.name) ||
      (selector["ray.io/node-type"] && selector["ray.io/node-type"] !== "head")
    )
      return false;
    if (c.service) return m.name === c.service;
    return selector["ray.io/cluster"] === c.name && selector["ray.io/node-type"] === "head";
  });
  if (matches.length !== 1) throw Error(matches.length ? "Ambiguous head Service" : "Head Service unavailable");
  const s = matches[0],
    ports = rows(obj(s.spec).ports).filter((p) => (p.protocol ?? "TCP") === "TCP");
  let found = ports.filter((p) => p.name === "dashboard" || p.targetPort === "dashboard");
  if (!found.length) found = ports.filter((p) => num(p.targetPort ?? p.port) === (c.dashboardPort ?? 8265));
  if (found.length !== 1) throw Error("Dashboard Service port unknown");
  const portName = str(found[0].name);
  return (
    "/api/v1" +
    nsPath(c.ns) +
    "/services/" +
    segment(metadata(s).name) +
    (portName ? ":" + segment(portName) : "") +
    "/proxy"
  );
}
export async function kubernetes(read: Read, c: Cluster, signal: AbortSignal) {
  const ns = nsPath(c.ns),
    core = "/api/v1" + ns,
    labels = { labelSelector: "ray.io/cluster=" + c.name };
  const [pods, jobs, services, events] = await Promise.all([
    protect(() => list(read, core + "/pods", signal, (r) => [pod(r)].filter((p) => belongs(p, c)), labels), signal),
    protect(() => list(read, rayBase + c.apiVersion + ns + "/rayjobs", signal, (r) => kubeJob(r, c)), signal),
    protect(() => list(read, core + "/services", signal, (r) => [r]), signal),
    protect(
      () =>
        list(read, core + "/events", signal, (r) => [event(r)], {
          fieldSelector: "involvedObject.kind=Pod,reason=FailedScheduling",
        }),
      signal,
    ),
  ]);
  let proxy: string | undefined,
    serviceIssue = services.issue;
  try {
    if (!services.issue || c.service) proxy = dashboard(services.items, c);
  } catch (e) {
    serviceIssue = services.issue ?? (e as Error).message;
  }
  return { pods, jobs, events, proxy, serviceIssue };
}
export type KubeData = Awaited<ReturnType<typeof kubernetes>>;

function state<T>(v: unknown, project: (r: Fields) => T): Source<T> {
  const result = obj(envelope(v).result),
    items = rows(result.result).map(project);
  const partial =
    !!result.partial_failure_warning ||
    !!(Array.isArray(result.warnings) && result.warnings.length) ||
    (num(result.num_filtered) ?? Infinity) > items.length ||
    (num(result.total) ?? Infinity) > (num(result.num_after_truncation) ?? 0);
  return { items, issue: partial ? "Partial Ray State response" : undefined };
}
const formatTaskCount = new Intl.NumberFormat("en-US").format;
function taskCount(value: unknown) {
  const count = num(value);
  return count !== undefined && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}
function taskState(v: unknown, version?: string): Source<ReturnType<typeof task>> {
  const result = obj(envelope(v).result);
  const items = rows(result.result).map(task);
  const total = taskCount(result.total);
  const truncated = taskCount(result.num_after_truncation);
  const matched = taskCount(result.num_filtered);
  const limited = matched !== undefined && matched > items.length;
  const hasCounters = total !== undefined && truncated !== undefined && matched !== undefined;
  const consistent = hasCounters && total >= truncated && truncated >= matched && matched >= items.length;
  const details: string[] = [];

  if (!hasCounters) details.push("Ray task counters are incomplete.");
  else if (!consistent) details.push("Ray task counters are inconsistent.");

  if (consistent && total > truncated && version === "2.52.1") {
    // Ray 2.52.1 list_tasks adds num_status_task_events_dropped to num_after_truncation.
    const dropped = total - truncated;
    details.push(`Ray reports ${formatTaskCount(dropped)} dropped task-status ${dropped === 1 ? "event" : "events"}.`);
  } else if (!consistent || total > truncated) {
    const counts = Object.entries({
      total,
      num_after_truncation: truncated,
      num_filtered: limited ? undefined : matched,
    })
      .filter((entry): entry is [string, number] => entry[1] !== undefined)
      .map(([key, value]) => `${key} = ${formatTaskCount(value)}`);
    if (counts.length) details.push(`Ray reports ${counts.join(", ")}.`);
  }

  const warnings = Array.isArray(result.warnings) ? result.warnings : [result.warnings];
  const warningText = [result.partial_failure_warning, ...warnings].map((value) => str(value)?.trim()).filter(Boolean);
  if (warningText.length) details.push(warningText.join(" · "));

  if (!limited && !details.length) return { items };
  const returned = limited
    ? `${formatTaskCount(items.length)} of ${formatTaskCount(matched)} matching tasks returned.`
    : `${formatTaskCount(items.length)} running ${items.length === 1 ? "task" : "tasks"} returned.`;
  return { items, issue: [returned, ...details].join(" ") };
}
export async function rayData(read: Read, proxy: string, signal: AbortSignal) {
  const source = <T>(path: string, parse: (v: unknown) => Source<T> | Promise<Source<T>>) =>
    protect(async () => parse(await read(proxy + path, signal)), signal);
  const query = "?detail=true&limit=1000&timeout=8";
  const filter = (value: string) => "&filter_keys=state&filter_predicates=%3D&filter_values=" + value;
  const runtimeVersion = source("/api/version", (v) => {
    const version = str(obj(v).ray_version);
    if (!version) throw Error("Runtime version unavailable");
    return { items: [version] };
  });
  const [jobs, nodes, actors, tasks, serve, summary, idle, version] = await Promise.all([
    source("/api/jobs/", (v) => ({ items: rows(v).map(rayJob) })),
    source("/api/v0/nodes" + query, (v) => state(v, rayNode)),
    source("/api/v0/actors" + query + filter("ALIVE"), (v) => state(v, actor)),
    source("/api/v0/tasks" + query + filter("RUNNING"), async (v) => taskState(v, (await runtimeVersion).items[0])),
    source("/api/serve/applications/", (v) => ({ items: replicas(v) })),
    source("/nodes?view=summary", (v) => ({ items: nodeSummary(v) })),
    source("/api/cluster_status", (v) => {
      const status = obj(envelope(v).clusterStatus),
        report = obj(status.loadMetricsReport);
      const at = time((num(status.time) ?? 0) * 1000);
      return { items: Object.entries(obj(report.idleTimeMap)).map(([id, value]) => ({ id, ms: num(value), at })) };
    }),
    runtimeVersion,
  ]);
  return { jobs, nodes, actors, tasks, serve, summary, idle, version };
}
export type RayData = Awaited<ReturnType<typeof rayData>>;
export const podPath = (p: { ns: string; name: string }) => "/api/v1" + nsPath(p.ns) + "/pods/" + segment(p.name);

export async function checkPodIdentity(p: Pick<Pod, "ns" | "name" | "uid">, signal: AbortSignal) {
  const row = obj(await readCluster(podPath(p), signal));
  signal.throwIfAborted();
  if (obj(row.metadata).uid !== p.uid) throw Error("Pod identity changed. Refresh this view.");
}

export async function readJobLogs(proxy: string, submission: string, signal: AbortSignal) {
  const { logs } = obj(await readCluster(`${proxy}/api/jobs/${segment(submission)}/logs`, signal));
  if (typeof logs !== "string") throw Error("Unexpected Ray log response");
  return logs;
}

export const podLogLines = 200;
export const logDisplayLimit = 256 * 1024;

export async function readPodLogs(p: Pod, container: string, previous: boolean, signal: AbortSignal) {
  const params = new URLSearchParams({
    container,
    tailLines: String(podLogLines),
    limitBytes: String(logDisplayLimit),
  });
  if (previous) params.set("previous", "true");
  await checkPodIdentity(p, signal);
  // OpenShift can reject an explicit text/plain Accept header for the log subresource.
  const logs = await readClusterBody(`${podPath(p)}/log?${params}`, signal, "*/*");
  // The log subresource is addressed by name, so verify the pod still has the same UID after reading it.
  await checkPodIdentity(p, signal);
  return logs;
}
