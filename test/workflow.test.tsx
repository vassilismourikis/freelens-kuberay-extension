// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RayPage } from "../src/renderer/page";
import { clusterRow, droppedTaskEventsResult, fixture, proxy, state } from "./fixtures";
const showDetails = vi.hoisted(() => vi.fn());
vi.mock("@freelensapp/extensions", () => ({
  Renderer: { Navigation: { showDetails }, K8sApi: { namespaceStore: { contextNamespaces: ["lab"] } } },
}));
beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  showDetails.mockClear();
});
function mockConnection(options: Parameters<typeof fixture>[0] = {}) {
  const read = fixture(options);
  const fetcher = vi.fn(async (path: string, init: RequestInit) => {
    expect(init.method).toBe("GET");
    expect(path.startsWith("/api-kube/")).toBe(true);
    if (options.denied && path.includes("/proxy/")) return new Response(null, { status: 403 });
    return Response.json(await read(path.slice("/api-kube".length), init.signal!));
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
async function selectFailedJob() {
  render(<RayPage />);
  await screen.findByText("Cluster configuration");
  fireEvent.change(screen.getByLabelText("RayCluster"), { target: { value: "sample" } });
  fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "FAILED" } });
  fireEvent.click(await screen.findByRole("button", { name: "batch-1" }));
  return screen.findByRole("region", { name: "Job evidence" });
}
it("opens a failed job's UID-checked native pod drawer", async () => {
  const fetcher = mockConnection();
  const detail = await selectFailedJob();
  expect(within(detail).getByText("OOMKilled")).toBeTruthy();
  expect(within(detail).getByText("4Gi")).toBeTruthy();
  fireEvent.click(within(detail).getByRole("button", { name: "worker-a" }));
  await waitFor(() => expect(showDetails).toHaveBeenCalledWith("/api/v1/namespaces/lab/pods/worker-a"));
  expect(fetcher.mock.calls.some(([p]) => p === "/api-kube" + proxy + "/api/jobs/")).toBe(true);
});
it("withholds the drawer when a name has been reused before the click", async () => {
  mockConnection({ drawerUid: "replacement" });
  const detail = await selectFailedJob();
  fireEvent.click(within(detail).getByRole("button", { name: "worker-a" }));
  await screen.findByText(/Pod identity changed/);
  expect(showDetails).not.toHaveBeenCalled();
});
it("keeps pod details and scheduling events usable when every dashboard request gets 403", async () => {
  mockConnection({ denied: true });
  render(<RayPage />);
  await screen.findByText(/Ray jobs · Access denied/);
  fireEvent.click(screen.getByRole("button", { name: "Workers" }));
  expect(screen.getByText(/0\/2 nodes available/)).toBeTruthy();
  expect(screen.getAllByText("unknown (incomplete activity data)").length).toBeGreaterThan(0);
  expect(screen.getAllByText("OOMKilled").length).toBeGreaterThan(0);
});
function workerTasks() {
  fireEvent.click(screen.getByRole("button", { name: "Workers" }));
  const worker = screen.getByRole("button", { name: "worker-b" }).closest("article")!;
  return within(worker).getByText("Tasks in RUNNING state").nextElementSibling?.textContent;
}
it("reports Ray 2.52.1 dropped task-status events when no running rows were returned", async () => {
  const fetcher = mockConnection({ rayVersion: "2.52.1", taskResult: droppedTaskEventsResult });
  render(<RayPage />);
  await screen.findByText("Ray tasks · 0 running tasks returned. Ray reports 726,977 dropped task-status events.");
  const request = fetcher.mock.calls.find(([path]) => path.startsWith("/api-kube" + proxy + "/api/v0/tasks?"));
  const params = new URLSearchParams(request?.[0].split("?")[1]);
  expect(params.get("limit")).toBe("1000");
  expect(params.get("filter_keys")).toBe("state");
  expect(params.get("filter_predicates")).toBe("=");
  expect(params.get("filter_values")).toBe("RUNNING");
  expect(workerTasks()).toBe("unknown (incomplete activity data)");
});
it.each([0, 42])("shows no task gap for zero matches with %i task records before filtering", async (total) => {
  mockConnection({
    rayVersion: "2.52.1",
    taskResult: { ...state([]).data.result, total, num_after_truncation: total },
  });
  render(<RayPage />);
  await screen.findByText("2.52.1");
  expect(screen.queryByText(/^Ray tasks ·/)).toBeNull();
  expect(workerTasks()).toBe("none reported");
});
it("reports how many matching tasks were returned and preserves the rows when limited", async () => {
  const tasks = Array.from({ length: 1000 }, (_, i) => ({
    task_id: "task-" + i,
    name: "step-" + i,
    state: "RUNNING",
    job_id: "01000000",
    node_id: i === 0 ? "node-b" : "node-a",
  }));
  mockConnection({
    rayVersion: "2.52.1",
    taskResult: { ...state(tasks).data.result, total: 1009, num_after_truncation: 1002, num_filtered: 1001 },
  });
  render(<RayPage />);
  await screen.findByText(
    "Ray tasks · 1,000 of 1,001 matching tasks returned. Ray reports 7 dropped task-status events.",
  );
  expect(workerTasks()).toBe("step-0 · job 01000000 · unknown (incomplete activity data)");
});
it("surfaces nonempty warning text from Ray", async () => {
  mockConnection({
    taskResult: {
      ...state([]).data.result,
      partial_failure_warning: "Task data is incomplete.",
      warnings: ["", " ", "Some task events are unavailable."],
    },
  });
  render(<RayPage />);
  await screen.findByText(
    "Ray tasks · 0 running tasks returned. Task data is incomplete. · Some task events are unavailable.",
  );
  expect(workerTasks()).toBe("unknown (incomplete activity data)");
});
it("keeps task evidence incomplete when counters are missing", async () => {
  mockConnection({ rayVersion: "2.52.1", taskResult: { total: 726977, result: [] } });
  render(<RayPage />);
  await screen.findByText(
    "Ray tasks · 0 running tasks returned. Ray task counters are incomplete. Ray reports total = 726,977.",
  );
  expect(workerTasks()).toBe("unknown (incomplete activity data)");
});
it.each(["2.53.0", null])("reports raw counters when the runtime version is %s", async (rayVersion) => {
  mockConnection({ rayVersion, taskResult: droppedTaskEventsResult });
  render(<RayPage />);
  await screen.findByText(
    "Ray tasks · 0 running tasks returned. Ray reports total = 726,977, num_after_truncation = 0, num_filtered = 0.",
  );
});
it("cancels outstanding reads on RayCluster selection change and unmount", async () => {
  const pending: AbortSignal[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path.includes("/rayclusters?"))
      return Response.json({
        items: [clusterRow, { ...clusterRow, metadata: { ...clusterRow.metadata, uid: "next", name: "next" } }],
      });
    pending.push(init.signal!);
    return new Promise<Response>((_, reject) =>
      init.signal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }),
    );
  });
  const page = render(<RayPage />);
  await waitFor(() => expect(pending.length).toBe(4));
  fireEvent.change(screen.getByLabelText("RayCluster"), { target: { value: "next" } });
  await waitFor(() => expect(pending.length).toBe(8));
  expect(pending.slice(0, 4).every((s) => s.aborted)).toBe(true);
  page.unmount();
  expect(pending.every((s) => s.aborted)).toBe(true);
});
