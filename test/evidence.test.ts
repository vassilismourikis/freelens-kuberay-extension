import { describe, expect, it, vi } from "vitest";
import { dashboard, discover, kubernetes, rayData, readCluster, readPodLogs } from "../src/renderer/data";
import { activity, driver, jobsFor, snapshot, versionHint } from "../src/renderer/evidence";
import { cluster, pod, rayJob, nodeSummary } from "../src/renderer/schema";
import {
  busy,
  clusterRow,
  envelope,
  failed,
  fixture,
  proxy,
  rayJobs,
  retained,
  service,
  state,
  worker,
} from "./fixtures";
const selected = cluster(clusterRow);
const signal = new AbortController().signal;
describe("pod and Ray evidence", () => {
  it("uses the driver node, scoped IP and lifetime; preserves actual OOM evidence and RayJob identity", async () => {
    const read = fixture(),
      k = await kubernetes(read, selected, signal),
      r = await rayData(read, k.proxy!, signal),
      jobs = jobsFor(k, r);
    expect(jobs).toHaveLength(2);
    const j = jobs.find((j) => j.submission === "batch-1")!;
    expect(j).toMatchObject({ cr: "batch-cr", id: "01000000", end: failed });
    const p = driver(selected, j, k.pods.items, r.nodes.items).pod;
    expect(p?.name).toBe("worker-a");
    expect(p?.containers[0]).toMatchObject({
      memory: "4Gi",
      restarts: 1,
      previous: { reason: "OOMKilled", finished: failed - 1000 },
    });
    expect(JSON.stringify(j)).not.toContain("runtime_env");
    expect(jobs.find((j) => j.type === "DRIVER")?.entry).toBe("simulate.py");
  });
  it("rejects reused IPs for both node-ID and address-only history, cross-cluster pods and absent times", async () => {
    const replacement = worker("new-worker", retained.status.podIP);
    replacement.metadata.creationTimestamp = new Date(failed + 100).toISOString();
    const j = rayJob(rayJobs[0]),
      r = await rayData(fixture(), proxy, signal);
    for (const nodes of [r.nodes.items, []]) expect(driver(selected, j, [pod(replacement)], nodes).pod).toBeUndefined();
    const other = { ...pod(retained), owner: "other" };
    expect(driver(selected, j, [other], r.nodes.items).pod).toBeUndefined();
    expect(driver(selected, { ...j, start: undefined }, [pod(retained)], []).pod).toBeUndefined();
    expect(driver(selected, { ...j, ip: busy.status.podIP }, [pod(retained)], r.nodes.items).pod).toBeUndefined();
    expect(driver(selected, j, [{ ...pod(retained), hostNetwork: true }], []).pod).toBeUndefined();
  });
  it("surfaces actual scheduling events, CPU-only actors, direct drivers and Serve replicas", async () => {
    const read = fixture(),
      k = await kubernetes(read, selected, signal),
      r = await rayData(read, proxy, signal);
    const a = activity(pod(busy), selected, k, r);
    expect(a.actors[0]).toMatchObject({ resources: "CPU 1", job: "01000000" });
    expect(a.knownDrivers.map((j) => j.id)).toEqual(["02000000"]);
    expect(a.serve[0].id).toBe("r1");
    expect(a.stats?.devices[0].utilization).toBe(0);
    expect(a.idle).toBeUndefined();
    expect(k.events.items[0].message).toContain("Insufficient");
    expect(a.tasks[0].job).toBe("01000000");
  });
  it("keeps Kubernetes-only jobs and worker evidence when proxy access is denied", async () => {
    const read = fixture({ denied: true }),
      k = await kubernetes(read, selected, signal),
      r = await rayData(read, proxy, signal);
    expect(k.pods.items).toHaveLength(3);
    expect(jobsFor(k, r)[0].cr).toBe("batch-cr");
    expect(r.actors.issue).toContain("403");
    expect(activity(pod(busy), selected, k, r).missing("actors")).toBe(true);
    expect(driver(selected, jobsFor(k, r)[0], k.pods.items, []).pod).toBeUndefined();
  });
  it("keeps source errors, truncation and unavailable measurements distinct from zero", async () => {
    const r = await rayData(
      async (path) => {
        if (path.includes("/actors?"))
          return { result: true, data: { result: { ...state([]).data.result, num_filtered: 4 } } };
        if (path.includes("/jobs/")) return { unexpected: true };
        return fixture()(path, signal);
      },
      proxy,
      signal,
    );
    expect(r.actors.issue).toContain("Partial");
    expect(r.jobs.issue).toContain("format");
    expect(
      nodeSummary(envelope({ summary: [{ raylet: { nodeId: "dead", objectStoreUsedMemory: 0 } }] }))[0].used,
    ).toBeUndefined();
  });
  it("prefers an explicit KubeRay instance ID and rejects a conflicting pod name", async () => {
    const r = await rayData(fixture(), proxy, signal),
      j = rayJob(rayJobs[0]);
    const n = { ...r.nodes.items[0], instance: retained.metadata.name };
    const p = { ...pod(retained), usesPodName: true };
    expect(driver(selected, j, [p], [n]).evidence).toContain("instance ID");
    expect(driver(selected, j, [{ ...p, name: "another" }], [n]).pod).toBeUndefined();
  });
  it("uses a timestamped idle measurement only within the node incarnation", async () => {
    const read = fixture(),
      k = await kubernetes(read, selected, signal),
      r = await rayData(read, proxy, signal);
    r.idle.items = [{ id: busy.status.podIP, ms: 123, at: failed }];
    expect(activity(pod(busy), selected, k, r).idle).toBe(123);
    r.idle.items[0].at = failed - 86400000;
    expect(activity(pod(busy), selected, k, r).idle).toBeUndefined();
  });
  it("can establish node identity from the dashboard node summary when State is unavailable", async () => {
    const read = fixture(),
      k = await kubernetes(read, selected, signal),
      r = await rayData(read, proxy, signal);
    r.nodes = { items: [], issue: "Access denied" };
    r.summary.items = nodeSummary(
      envelope({
        summary: [
          {
            raylet: {
              nodeId: "node-a",
              nodeManagerAddress: retained.status.podIP,
              startTimeMs: failed - 100000,
              state: "DEAD",
            },
          },
        ],
      }),
    );
    expect(snapshot(selected, k, r).matches.get("submission/batch-1")?.pod?.uid).toBe(retained.metadata.uid);
  });
  it("caps streamed dashboard responses and refuses redirects", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Uint8Array(8 * 1024 * 1024 + 1)));
    try {
      await expect(readCluster(proxy + "/api/jobs/", signal)).rejects.toThrow("exceeds 8 MiB");
      expect(fetcher.mock.calls[0][1]).toMatchObject({ method: "GET", redirect: "error", mode: "same-origin" });
    } finally {
      fetcher.mockRestore();
    }
  });
  it.each([false, true])("accepts plain-text pod logs on the first request (previous=%s)", async (previous) => {
    const path = "/api-kube/api/v1/namespaces/lab/pods/worker-a";
    const output = "Starting worker\n  Connection timed out\nRetrying…\n";
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url) === path) return Response.json(retained);
      if (new Headers(init?.headers).get("Accept") !== "*/*") return new Response(null, { status: 406 });
      return new Response(output, { headers: { "Content-Type": "text/plain" } });
    });
    try {
      await expect(readPodLogs(pod(retained), "compute", previous, signal)).resolves.toBe(output);
      expect(
        fetcher.mock.calls.map(([url, init]) => [String(url).split("?")[0], new Headers(init?.headers).get("Accept")]),
      ).toEqual([
        [path, "application/json"],
        [path + "/log", "*/*"],
        [path, "application/json"],
      ]);
      const query = new URLSearchParams(String(fetcher.mock.calls[1][0]).split("?")[1]);
      expect(query.get("previous")).toBe(previous ? "true" : null);
    } finally {
      fetcher.mockRestore();
    }
  });
  it("recognizes the discovered Service port, rejects ambiguity and foreign selectors", () => {
    expect(dashboard([service], selected)).toBe(proxy);
    expect(() => dashboard([service, service], selected)).toThrow("Ambiguous");
    expect(() =>
      dashboard([{ ...service, spec: { ...service.spec, selector: { "ray.io/cluster": "other" } } }], selected),
    ).toThrow("unavailable");
  });
  it("classifies only verified idle-timer releases", () => {
    expect(versionHint("2.54.1")).toContain("lacks");
    expect(versionHint("2.55.0")).toContain("contains");
    expect(versionHint("2.55.0-dev")).toContain("no verified");
  });
  it("falls back to scoped lists on 403 and distinguishes a missing CRD", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (path) => {
      if (String(path).includes("/namespaces/lab/")) return Response.json({ items: [clusterRow] });
      return new Response(null, { status: 403 });
    });
    try {
      expect((await discover(readCluster, "", ["lab"], signal)).items[0].uid).toBe("sample");
      fetcher.mockResolvedValue(new Response(null, { status: 404 }));
      expect((await discover(readCluster, "lab", [], signal)).issue).toContain("404");
    } finally {
      fetcher.mockRestore();
    }
  });
});
