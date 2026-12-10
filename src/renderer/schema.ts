// Project API responses onto fields used by the inspector. In particular, keep
// runtime_env, container environment values and user-supplied job metadata out of state.
export type Fields = Record<string, unknown>;
export const obj = (v: unknown): Fields => (v && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : {});
export const str = (v: unknown) => (typeof v === "string" && v.length ? v : undefined);
export const num = (v: unknown) =>
  (typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v))) && Number.isFinite(Number(v))
    ? Number(v)
    : undefined;
export function time(v: unknown) {
  const ms = num(v) ?? (typeof v === "string" ? Date.parse(v) : NaN);
  return ms > 0 && Number.isFinite(ms) ? ms : undefined;
}
export function rows(v: unknown): Fields[] {
  if (!Array.isArray(v) || v.some((item) => item == null || typeof item !== "object" || Array.isArray(item))) {
    throw Error("Unexpected response format");
  }
  return v;
}
const optionalRows = (v: unknown) => rows(v ?? []);
export function strings(v: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(obj(v)).filter((pair): pair is [string, string] => typeof pair[1] === "string"),
  );
}
export function metadata(row: Fields) {
  const m = obj(row.metadata);
  if (!str(m.name) || !str(m.namespace) || !str(m.uid)) throw Error("Missing Kubernetes object identity");
  return {
    name: m.name as string,
    ns: m.namespace as string,
    uid: m.uid as string,
    created: time(m.creationTimestamp),
    deleted: time(m.deletionTimestamp),
    labels: strings(m.labels),
    owner: optionalRows(m.ownerReferences).find(
      (x) => x.kind === "RayCluster" && str(x.apiVersion)?.startsWith("ray.io/"),
    )?.uid,
  };
}
export function container(row: Fields) {
  const res = obj(row.resources),
    requests = strings(res.requests),
    limits = strings(res.limits);
  const gpu = Object.entries({ ...limits, ...requests })
    .filter(([key]) => /\/(?:[^/]*gpu[^/]*|mig-[^/]+)$/i.test(key))
    .map(([key, amount]) => ({ key, amount, fromLimit: !(key in requests) }));
  return { name: str(row.name), memory: limits.memory, gpu };
}
function schedulingExtras(spec: Fields) {
  const extras = optionalRows(spec.initContainers).map((c) => ({
    ...container(c),
    name: (str(c.name) ?? "unknown") + " · init",
  }));
  const overhead = container({ name: "pod overhead", resources: { requests: spec.overhead } });
  if (overhead.gpu.length) extras.push({ ...overhead, name: "pod overhead" });
  return extras;
}
export function cluster(row: Fields) {
  const spec = obj(row.spec),
    head = obj(obj(row.status).head);
  return {
    ...metadata(row),
    apiVersion: row.apiVersion === "ray.io/v1alpha1" ? "v1alpha1" : "v1",
    version: str(spec.rayVersion),
    head: str(head.podName),
    service: str(head.serviceName),
    autoscaling: typeof spec.enableInTreeAutoscaling === "boolean" ? spec.enableInTreeAutoscaling : undefined,
    idle: num(obj(spec.autoscalerOptions).idleTimeoutSeconds),
    dashboardPort: num(obj(obj(spec.headGroupSpec).rayStartParams)["dashboard-port"]),
    groups: optionalRows(spec.workerGroupSpecs).map((g) => ({
      name: str(g.groupName),
      min: num(g.minReplicas),
      max: num(g.maxReplicas),
      idle: num(g.idleTimeoutSeconds),
      containers: [
        ...optionalRows(obj(obj(g.template).spec).containers).map(container),
        ...schedulingExtras(obj(obj(g.template).spec)),
      ],
    })),
  };
}
export type Cluster = ReturnType<typeof cluster>;
function termination(state: unknown) {
  const term = obj(obj(state).terminated);
  return Object.keys(term).length
    ? {
        reason: str(term.reason),
        started: time(term.startedAt),
        finished: time(term.finishedAt),
        code: num(term.exitCode),
      }
    : undefined;
}
export function pod(row: Fields) {
  const spec = obj(row.spec),
    status = obj(row.status),
    statuses = optionalRows(status.containerStatuses);
  const containers = optionalRows(spec.containers);
  const usesPodName = optionalRows(containers[0]?.env).some(
    (e) => e.name === "RAY_CLOUD_INSTANCE_ID" && obj(obj(e.valueFrom).fieldRef).fieldPath === "metadata.name",
  );
  return {
    ...metadata(row),
    usesPodName,
    extraRequests: schedulingExtras(spec),
    phase: str(status.phase),
    ip: str(status.podIP),
    hostNetwork: spec.hostNetwork === true,
    ready: optionalRows(status.conditions).some((c) => c.type === "Ready" && c.status === "True"),
    scheduled: str(
      optionalRows(status.conditions).find((c) => c.type === "PodScheduled" && c.status === "False")?.message,
    ),
    containers: containers.map((c) => {
      const s = statuses.find((x) => x.name === c.name);
      return {
        ...container(c),
        restarts: num(s?.restartCount),
        current: termination(s?.state),
        previous: termination(s?.lastState),
      };
    }),
  };
}
export type Pod = ReturnType<typeof pod>;
export type Job = {
  key: string;
  type: string;
  submission?: string;
  id?: string;
  status?: string;
  entry?: string;
  start?: number;
  end?: number;
  node?: string;
  ip?: string;
  agentIp?: string;
  pid?: string;
  exit?: number;
  cr?: string;
  deployment?: string;
};
export function rayJob(row: Fields): Job {
  const driver = obj(row.driver_info),
    submission = str(row.submission_id),
    id = str(row.job_id) ?? str(driver.id);
  if (!submission && !id) throw Error("Missing Ray job identity");
  let agentIp: string | undefined;
  try {
    const host = new URL(String(row.driver_agent_http_address)).hostname.replace(/^\[|\]$/g, "");
    if (host.includes(":") || /^\d+(\.\d+){3}$/.test(host)) agentIp = host;
  } catch {
    /* Optional evidence. Never connect to the reported address. */
  }
  return {
    key: submission ? "submission/" + submission : "driver/" + id,
    type: str(row.type) ?? "Ray",
    submission,
    id,
    status: str(row.status),
    entry: str(row.entrypoint),
    start: time(row.start_time),
    end: time(row.end_time),
    node: str(row.driver_node_id),
    ip: str(driver.node_ip_address),
    pid: str(driver.pid),
    agentIp,
    exit: num(row.driver_exit_code),
  };
}
export function kubeJob(row: Fields, selected: Cluster): Job[] {
  const m = metadata(row),
    s = obj(row.status),
    spec = obj(row.spec),
    info = obj(s.rayJobInfo);
  if (m.ns !== selected.ns || (s.rayClusterName ?? obj(spec.clusterSelector)["ray.io/cluster"]) !== selected.name)
    return [];
  const submission = str(s.jobId) ?? str(spec.jobId);
  return [
    {
      key: "cr/" + m.uid,
      cr: m.name,
      type: "RayJob",
      submission,
      status: str(s.jobStatus),
      entry: str(spec.entrypoint),
      deployment: str(s.jobDeploymentStatus),
      start: time(info.startTime),
      end: time(info.endTime),
    },
  ];
}
export function rayNode(row: Fields) {
  if (!str(row.node_id)) throw Error("Missing Ray node ID");
  return {
    id: row.node_id as string,
    ip: str(row.node_ip),
    name: str(row.node_name),
    state: str(row.state),
    start: time(row.start_time_ms),
    end: time(row.end_time_ms),
  };
}
export type RayNode = ReturnType<typeof rayNode> & { instance?: string };
export function actor(row: Fields) {
  if (!str(row.actor_id) || !str(row.state)) throw Error("Missing Ray actor identity or state");
  return {
    id: str(row.actor_id),
    name: str(row.name) ?? str(row.class_name),
    node: str(row.node_id),
    job: str(row.job_id),
    state: str(row.state),
    resources:
      row.required_resources == null
        ? undefined
        : Object.entries(obj(row.required_resources))
            .map(([k, v]) => k + " " + num(v))
            .join(", ") || "none",
  };
}
export function task(row: Fields) {
  if (!str(row.task_id)) throw Error("Missing Ray task identity");
  return {
    id: str(row.task_id),
    name: str(row.name) ?? str(row.func_or_class_name),
    node: str(row.node_id),
    job: str(row.job_id),
    state: str(row.state),
  };
}
export function replicas(v: unknown) {
  const apps = obj(v).applications;
  if (!apps || typeof apps !== "object" || Array.isArray(apps)) throw Error("Unexpected Serve response");
  return Object.entries(apps).flatMap(([app, body]) =>
    Object.entries(obj(obj(body).deployments)).flatMap(([deployment, d]) =>
      rows(obj(d).replicas).map((r) => ({
        app,
        deployment,
        id: str(r.replica_id),
        actor: str(r.actor_id),
        node: str(r.node_id),
        state: str(r.state),
      })),
    ),
  );
}
export function envelope(v: unknown) {
  if (obj(v).result !== true) throw Error("Ray endpoint unavailable");
  return obj(obj(v).data);
}
export function nodeSummary(v: unknown) {
  const data = envelope(v),
    logical = obj(data.nodeLogicalResources);
  return rows(data.summary).map((s) => {
    const r = obj(s.raylet),
      store = obj(r.storeStats),
      id = str(r.nodeId);
    // Ray synthesizes zero used/available when storeStats is missing.
    const capacity = num(store.objectStoreBytesAvail);
    const reported = num(r.objectStoreUsedMemory);
    const used = num(store.objectStoreBytesUsed) ?? (capacity || reported ? reported : undefined);
    const node: RayNode | undefined = id
      ? {
          ...rayNode({
            node_id: id,
            node_ip: r.nodeManagerAddress,
            state: r.state,
            start_time_ms: r.startTimeMs,
            end_time_ms: r.endTimeMs,
          }),
          instance: str(r.instanceId),
        }
      : undefined;
    return {
      id,
      node,
      used,
      capacity,
      logical: id ? str(logical[id]) : undefined,
      devices: optionalRows(s.gpus).map((gpu, i) => ({
        index: num(gpu.index) ?? i,
        utilization: num(gpu.utilizationGpu),
      })),
      sampled: num(s.now) ? time(Number(s.now) * 1000) : undefined,
    };
  });
}
export function event(row: Fields) {
  return {
    uid: str(obj(row.involvedObject).uid),
    reason: str(row.reason),
    message: str(row.message),
    at:
      time(obj(row.series).lastObservedTime) ??
      time(row.lastTimestamp) ??
      time(row.eventTime) ??
      time(obj(row.metadata).creationTimestamp),
    source: str(row.reportingComponent) ?? str(obj(row.source).component),
  };
}
