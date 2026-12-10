import { belongs } from "./data";
import type { KubeData, RayData } from "./data";
import type { Cluster, Job, Pod, RayNode } from "./schema";

export function jobsFor(kube: KubeData, ray?: RayData): Job[] {
  const submitted = ray?.jobs.items ?? [],
    linked = new Set<string>();
  const result = submitted.map((j) => {
    const matches = kube.jobs.items.filter((cr) => j.submission && cr.submission === j.submission);
    if (matches.length !== 1) return j;
    linked.add(matches[0].key);
    return { ...j, cr: matches[0].cr, deployment: matches[0].deployment };
  });
  return [...result, ...kube.jobs.items.filter((j) => !linked.has(j.key))].sort(
    (a, b) => (b.start ?? 0) - (a.start ?? 0) || a.key.localeCompare(b.key),
  );
}
function contains(p: Pod, at: number | undefined) {
  if (!at || !p.created || at < p.created || (p.deleted && at > p.deleted)) return false;
  const rayContainer = p.containers[0];
  return !rayContainer?.current?.finished || at <= rayContainer.current.finished;
}
function explicit(p: Pod, n: RayNode) {
  return p.usesPodName && !!n.instance && n.instance === p.name;
}
function hostedNode(p: Pod, n: RayNode) {
  // A node incarnation must start inside this pod's lifetime. Ray node IDs
  // survive in the dashboard after the Kubernetes pod has been replaced.
  if (!contains(p, n.start) || (p.usesPodName && n.instance && n.instance !== p.name)) return false;
  if (n.ip && p.ip && n.ip !== p.ip) return false;
  return explicit(p, n) || (!p.hostNetwork && !!n.ip && n.ip === p.ip);
}
export function liveNode(p: Pod, nodes: RayNode[]) {
  const matches = nodes.filter((n) => n.state === "ALIVE" && hostedNode(p, n));
  return matches.length === 1 ? matches[0] : undefined;
}
export function nodeForJob(job: Job, p: Pod | undefined, nodes: RayNode[]) {
  if (job.node) return nodes.find((n) => n.id === job.node);
  const started = job.start;
  if (!p || !started) return undefined;
  const matches = nodes.filter(
    (n) => hostedNode(p, n) && n.start && n.start <= started && (!n.end || n.end >= started),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
export function driver(c: Cluster, job: Job, pods: Pod[], nodes: RayNode[]): { pod?: Pod; evidence: string } {
  const pool = pods.filter((p) => belongs(p, c));
  const known = nodes.filter((n) => n.id === job.node);
  if (known.length > 1) return { evidence: "Conflicting Ray node records" };
  const node = known[0],
    addresses = new Set([job.ip, job.agentIp, node?.ip].filter((v): v is string => !!v));
  if (addresses.size > 1) return { evidence: "Driver and entrypoint node addresses disagree" };
  if (node && ((node.end && job.start && node.end < job.start) || (node.start && job.end && node.start > job.end))) {
    return { evidence: "Ray node lifetime conflicts with job timing" };
  }
  if (node?.start && (node.ip || node.instance)) {
    const eligible = pool.filter((p) => hostedNode(p, node) && (!job.end || (p.created && p.created <= job.end)));
    const named = eligible.filter((p) => explicit(p, node));
    const matches = named.length ? named : eligible;
    return matches.length === 1
      ? {
          pod: matches[0],
          evidence: named.length
            ? "Driver node ID → KubeRay instance ID (pod name) and pod lifetime"
            : "Driver node ID → Ray node IP and start time → cluster pod lifetime",
        }
      : { evidence: "No unique pod for the identified Ray node at its start time" };
  }
  const [ip] = addresses;
  if (!ip || !job.start) return { evidence: "Insufficient driver address or timing evidence" };
  const matches = pool.filter(
    (p) => !p.hostNetwork && p.ip === ip && contains(p, job.start) && (!job.end || contains(p, job.end)),
  );
  return matches.length === 1
    ? { pod: matches[0], evidence: "Driver address matched one cluster pod alive at job start" }
    : { evidence: "No unique pod with this IP at job start" };
}
export function versionHint(version?: string) {
  switch (version) {
    case "2.53.0":
      return "The reporter reproduced idle-timer resets on this release with autoscaler v2.";
    case "2.54.0":
    case "2.54.1":
      return "This tag includes the speculative scheduling fix (#60581) and lacks the follow-up guard (#60920).";
    case "2.55.0":
      return "This tag contains the follow-up guard (#60920) confirmed by the reporter.";
    default:
      return "This version has no verified classification for #60546.";
  }
}
function groupBy<T>(items: T[], key: (item: T) => string | undefined) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    if (!id) continue;
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}
export function snapshot(c: Cluster, k: KubeData, ray?: RayData) {
  const summaries = groupBy(ray?.summary.items ?? [], (s) => s.id);
  const stateNodes = ray?.nodes.items ?? [];
  const nodes: RayNode[] = stateNodes.map((n) => {
    const report = summaries.get(n.id)?.[0]?.node;
    return {
      ...n,
      instance: report?.instance,
      start: n.start ?? report?.start,
      end: n.end ?? report?.end,
      ip: n.ip ?? report?.ip,
    };
  });
  const ids = new Set(nodes.map((n) => n.id));
  for (const s of ray?.summary.items ?? []) if (s.node && !ids.has(s.node.id)) nodes.push(s.node);
  const byId = groupBy(nodes, (n) => n.id),
    byIp = groupBy(k.pods.items, (p) => p.ip),
    byName = groupBy(k.pods.items, (p) => p.name);
  const jobs = jobsFor(k, ray);
  const matches = new Map<string, ReturnType<typeof driver>>();
  for (const j of jobs) {
    const known = j.node ? (byId.get(j.node) ?? []) : [];
    const ip = j.ip ?? j.agentIp ?? known[0]?.ip;
    const pool = new Set([...(byIp.get(ip ?? "") ?? []), ...(byName.get(known[0]?.instance ?? "") ?? [])]);
    matches.set(j.key, driver(c, j, [...pool], known));
  }
  const running = jobs.filter((j) => j.status === "RUNNING");
  const drivers = groupBy(running, (j) => matches.get(j.key)?.pod?.uid);
  const unknownDrivers = !ray || !!ray.jobs.issue || running.some((j) => !matches.get(j.key)?.pod);
  return { jobs, matches, nodes, drivers, unknownDrivers };
}
export function activity(p: Pod, c: Cluster, k: KubeData, ray: RayData | undefined, evidence = snapshot(c, k, ray)) {
  const n = liveNode(p, evidence.nodes);
  const knownDrivers = evidence.drivers.get(p.uid) ?? [];
  const unknownDrivers = evidence.unknownDrivers;
  const actors = n ? (ray?.actors.items.filter((a) => a.node === n.id && a.state === "ALIVE") ?? []) : [];
  const tasks = n ? (ray?.tasks.items.filter((t) => t.node === n.id && t.state === "RUNNING") ?? []) : [];
  const serve = n
    ? (ray?.serve.items.filter(
        (r) => r.node === n.id || (!r.node && r.actor && actors.some((a) => a.id === r.actor)),
      ) ?? [])
    : [];
  const missing = (source: "actors" | "tasks" | "serve") => {
    if (!n || !ray || ray[source].issue) return true;
    if (source === "serve")
      return ray.serve.items.some(
        (r) => !r.node && (!r.actor || !ray.actors.items.some((a) => a.id === r.actor && a.node)),
      );
    return ray[source].items.some((item) => !item.node);
  };
  const stats = n ? ray?.summary.items.find((s) => s.id === n.id) : undefined;
  const timer = n
    ? ray?.idle.items.find(
        (i) => i.id === n.id || (i.id === n.ip && i.at && n.start && i.at >= n.start && contains(p, i.at)),
      )
    : undefined;
  return { n, knownDrivers, actors, tasks, serve, unknownDrivers, missing, stats, idle: timer?.ms, idleAt: timer?.at };
}
