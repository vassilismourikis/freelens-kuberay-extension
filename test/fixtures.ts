// Kubernetes and Ray wire fixtures. Addresses are RFC 5737 examples.
import type { Read } from "../src/renderer/data";

export const created = "2025-01-03T08:00:00Z",
  started = Date.parse(created) + 60000,
  failed = started + 90000;
const meta = (name: string, uid = name) => ({ name, namespace: "lab", uid, creationTimestamp: created });
export const clusterRow = {
  metadata: meta("sample"),
  spec: {
    rayVersion: "2.53.0",
    enableInTreeAutoscaling: true,
    autoscalerOptions: { idleTimeoutSeconds: 80 },
    workerGroupSpecs: [
      {
        groupName: "accelerated",
        minReplicas: 0,
        maxReplicas: 4,
        template: { spec: { containers: [{ name: "compute", resources: { requests: { "example.org/gpu": "1" } } }] } },
      },
    ],
  },
  status: { head: { podName: "control", serviceName: "dashboard-route" } },
};
export function worker(name: string, ip: string) {
  return {
    metadata: {
      ...meta(name),
      labels: { "ray.io/cluster": "sample", "ray.io/node-type": "worker", "ray.io/group": "accelerated" },
      ownerReferences: [{ kind: "RayCluster", apiVersion: "ray.io/v1", uid: "sample" }],
    },
    spec: {
      containers: [
        { name: "compute", resources: { requests: { "example.org/gpu": "1" }, limits: { memory: "4Gi" } } },
        { name: "observer" },
      ],
    },
    status: {
      phase: "Running",
      podIP: ip,
      conditions: [{ type: "Ready", status: "True" }],
      containerStatuses: [
        {
          name: "compute",
          restartCount: 1,
          lastState: {
            terminated: { reason: "OOMKilled", exitCode: 137, finishedAt: new Date(failed - 1000).toISOString() },
          },
        },
      ],
    },
  };
}
export const retained = worker("worker-a", "192.0.2.10"),
  busy = worker("worker-b", "192.0.2.11");
export const pending = {
  ...worker("worker-c", ""),
  status: {
    phase: "Pending",
    conditions: [{ type: "PodScheduled", status: "False", message: "Insufficient example.org/gpu" }],
  },
};
export const rayJobs = [
  {
    type: "SUBMISSION",
    submission_id: "batch-1",
    job_id: "01000000",
    status: "FAILED",
    entrypoint: "python batch.py",
    start_time: started,
    end_time: failed,
    driver_node_id: "node-a",
    driver_agent_http_address: "http://192.0.2.10:52365",
    driver_info: { id: "01000000", pid: "23", node_ip_address: "192.0.2.10" },
    metadata: { submission_host: "192.0.2.11" },
    runtime_env: { env_vars: { SAMPLE: "omitted" } },
  },
  {
    type: "DRIVER",
    job_id: "02000000",
    status: "RUNNING",
    entrypoint: "simulate.py",
    start_time: started,
    driver_info: { node_ip_address: "192.0.2.11", pid: "31", id: "02000000" },
  },
];
const cr = {
  metadata: meta("batch-cr"),
  spec: { entrypoint: "python batch.py" },
  status: {
    rayClusterName: "sample",
    jobId: "batch-1",
    jobStatus: "FAILED",
    jobDeploymentStatus: "Complete",
    dashboardURL: "unused",
    rayJobInfo: { endTime: new Date(failed).toISOString() },
  },
};
export const service = {
  metadata: meta("dashboard-route"),
  spec: {
    selector: { "ray.io/cluster": "sample", "ray.io/node-type": "head" },
    ports: [{ name: "inspect", port: 9040, targetPort: 8265 }],
  },
};
export const state = (items: unknown[]) => ({
  result: true,
  data: {
    result: {
      total: items.length,
      num_filtered: items.length,
      num_after_truncation: items.length,
      result: items,
      partial_failure_warning: "",
      warnings: [],
    },
  },
});
const nodes = [
  {
    node_id: "node-a",
    node_ip: retained.status.podIP,
    state: "DEAD",
    start_time_ms: started - 1000,
    end_time_ms: failed,
  },
  { node_id: "node-b", node_ip: busy.status.podIP, state: "ALIVE", start_time_ms: started - 1000, end_time_ms: 0 },
];
export const envelope = (data: unknown) => ({ result: true, data });
export const proxy = "/api/v1/namespaces/lab/services/dashboard-route:inspect/proxy";
export const droppedTaskEventsResult = {
  total: 726977,
  num_after_truncation: 0,
  num_filtered: 0,
  result: [],
  partial_failure_warning: "",
  warnings: null,
};
export function fixture(options: {
  denied?: boolean;
  pods?: unknown[];
  drawerUid?: string;
  rayVersion?: string | null;
  taskResult?: unknown;
} = {}): Read {
  return async (path, signal) => {
    signal.throwIfAborted();
    const [url] = path.split("?");
    if (url.startsWith(proxy + "/")) {
      if (options.denied) throw Error("Access denied (HTTP 403)");
      switch (url.slice(proxy.length)) {
        case "/api/version":
          return { version: "4", ray_version: options.rayVersion === undefined ? "2.53.0" : options.rayVersion };
        case "/api/jobs/":
          return rayJobs;
        case "/api/v0/nodes":
          return state(nodes);
        case "/api/v0/actors":
          return state([
            {
              actor_id: "actor-cpu",
              node_id: "node-b",
              job_id: "01000000",
              state: "ALIVE",
              class_name: "Index",
              required_resources: { CPU: 1 },
            },
          ]);
        case "/api/v0/tasks":
          if (options.taskResult !== undefined) return envelope({ result: options.taskResult });
          return state([{ task_id: "task-b", name: "step", state: "RUNNING", job_id: "01000000", node_id: "node-b" }]);
        case "/api/serve/applications/":
          return {
            applications: {
              inference: {
                deployments: {
                  model: {
                    replicas: [{ replica_id: "r1", actor_id: "actor-cpu", node_id: "node-b", state: "RUNNING" }],
                  },
                },
              },
            },
          };
        case "/nodes":
          return envelope({
            summary: [
              {
                raylet: { nodeId: "node-b", storeStats: { objectStoreBytesUsed: "80", objectStoreBytesAvail: "100" } },
                gpus: [{ index: 0, utilizationGpu: 0 }],
              },
            ],
            nodeLogicalResources: { "node-b": "1/4 CPU\n0/1 GPU" },
          });
        case "/api/cluster_status":
          return envelope({ clusterStatus: { loadMetricsReport: { idleTimeMap: {} } } });
      }
    }
    const items = url.endsWith("/rayclusters")
      ? [clusterRow]
      : url.endsWith("/pods")
        ? (options.pods ?? [retained, busy, pending])
        : url.endsWith("/services")
          ? [service]
          : url.endsWith("/rayjobs")
            ? [cr]
            : url.endsWith("/events")
              ? [
                  {
                    involvedObject: { uid: "worker-c" },
                    reason: "FailedScheduling",
                    source: { component: "scheduler" },
                    lastTimestamp: created,
                    message: "0/2 nodes available: 2 Insufficient example.org/gpu.",
                  },
                ]
              : undefined;
    if (items) return { metadata: {}, items };
    if (url.endsWith("/pods/worker-a"))
      return { ...retained, metadata: { ...retained.metadata, uid: options.drawerUid ?? retained.metadata.uid } };
    throw Error("Unexpected route " + path);
  };
}
