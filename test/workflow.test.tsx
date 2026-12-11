// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import RayRenderer from "../src/renderer/index";
import { RayPage } from "../src/renderer/page";
import { clusterRow, droppedTaskEventsResult, fixture, proxy, state } from "./fixtures";
const showDetails = vi.hoisted(() => vi.fn());
vi.mock("@freelensapp/extensions", () => ({
  Renderer: {
    LensExtension: class {},
    Navigation: { showDetails },
    K8sApi: { namespaceStore: { contextNamespaces: ["lab"] } },
  },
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
function mockConnection(
  options: Parameters<typeof fixture>[0] = {},
  logResponse?: (path: string, request: RequestInit) => Response | Promise<Response> | undefined,
) {
  const read = fixture(options);
  const fetcher = vi.fn(async (path: string, init: RequestInit) => {
    expect(init.method).toBe("GET");
    expect(path.startsWith("/api-kube/")).toBe(true);
    if (options.denied && path.includes("/proxy/")) return new Response(null, { status: 403 });
    const response = logResponse?.(path, init);
    if (response) return response;
    return Response.json(await read(path.slice("/api-kube".length), init.signal!));
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
async function selectFailedJob() {
  render(<RayPage view="jobs" />);
  fireEvent.change(await screen.findByLabelText("Status"), { target: { value: "FAILED" } });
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
it("loads submitted job output as text only after opening the log view", async () => {
  const path = "/api-kube" + proxy + "/api/jobs/batch-1/logs";
  const output = "Starting batch\n<img src=x>\nTraining failed\n";
  const fetcher = mockConnection({}, (url) => (url === path ? Response.json({ logs: output }) : undefined));
  const job = await selectFailedJob();
  expect(fetcher.mock.calls.some(([url]) => url === path)).toBe(false);
  fireEvent.click(within(job).getByRole("button", { name: "View Ray job logs" }));
  const logs = within(job).getByRole("region", { name: "Ray job logs" });
  const text = await within(logs).findByLabelText("Log output");
  expect(text.textContent).toBe(output);
  expect(text.querySelector("img")).toBeNull();
  fireEvent.click(within(logs).getByRole("button", { name: "Refresh logs" }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => url === path)).toHaveLength(2));
});
it("reports a denied job log request in the log panel", async () => {
  mockConnection({}, (url) =>
    url.endsWith("/api/jobs/batch-1/logs") ? new Response(null, { status: 403 }) : undefined,
  );
  const job = await selectFailedJob();
  fireEvent.click(within(job).getByRole("button", { name: "View Ray job logs" }));
  const logs = within(job).getByRole("region", { name: "Ray job logs" });
  expect((await within(logs).findByRole("alert")).textContent).toBe("Access denied (HTTP 403)");
});
it("cancels the log request when its panel closes", async () => {
  let logSignal: AbortSignal | undefined;
  mockConnection({}, (url, init) => {
    if (!url.endsWith("/api/jobs/batch-1/logs")) return undefined;
    const signal = init.signal!;
    logSignal = signal;
    return new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const job = await selectFailedJob();
  fireEvent.click(within(job).getByRole("button", { name: "View Ray job logs" }));
  await waitFor(() => expect(logSignal?.aborted).toBe(false));
  fireEvent.click(within(job).getByRole("button", { name: "Hide Ray job logs" }));
  expect(logSignal?.aborted).toBe(true);
});
it("reads the selected worker container and previous instance with bounded log requests", async () => {
  const path = "/api-kube/api/v1/namespaces/lab/pods/worker-a/log?";
  const fetcher = mockConnection({}, (url) => {
    if (!url.startsWith(path)) return;
    const params = new URLSearchParams(url.slice(path.length));
    return new Response(`${params.get("container")} ${params.get("previous") === "true" ? "previous" : "current"}`);
  });
  render(<RayPage view="workers" />);
  const namedWorker = await screen.findByRole("button", { name: "worker-a" });
  const worker = within(namedWorker.closest("article")!);
  fireEvent.click(worker.getByRole("button", { name: "View worker pod logs" }));
  const logs = within(worker.getByRole("region", { name: "worker pod logs" }));
  await logs.findByText("compute current");
  fireEvent.change(logs.getByLabelText("Container"), { target: { value: "observer" } });
  await logs.findByText("observer current");
  fireEvent.change(logs.getByLabelText("Instance"), { target: { value: "previous" } });
  await logs.findByText("observer previous");
  const requests = fetcher.mock.calls.filter(([url]) => url.startsWith(path));
  expect(requests.map(([url]) => new URLSearchParams(url.slice(path.length)).get("tailLines"))).toEqual([
    "200",
    "200",
    "200",
  ]);
  expect(requests.every(([url]) => new URLSearchParams(url.slice(path.length)).get("limitBytes") === "262144")).toBe(
    true,
  );
});
it("withholds pod log output if the pod UID changes during the read", async () => {
  const path = "/api-kube/api/v1/namespaces/lab/pods/worker-a";
  let identityChecks = 0;
  mockConnection({}, (url) => {
    if (url === path && ++identityChecks === 2) return Response.json({ metadata: { uid: "replacement" } });
    if (url.startsWith(path + "/log?")) return new Response("log from an unverified pod");
    return undefined;
  });
  const job = await selectFailedJob();
  fireEvent.click(within(job).getByRole("button", { name: "View driver pod logs" }));
  const logs = within(within(job).getByRole("region", { name: "driver pod logs" }));
  expect((await logs.findByRole("alert")).textContent).toMatch(/Pod identity changed/);
  expect(logs.queryByLabelText("Log output")).toBeNull();
});
it("keeps pod details and scheduling events usable when every dashboard request gets 403", async () => {
  mockConnection({ denied: true });
  render(<RayPage view="workers" />);
  await screen.findByText(/Ray jobs · Access denied/);
  expect(screen.getByText(/0\/2 nodes available/)).toBeTruthy();
  expect(screen.getAllByText("unknown (incomplete activity data)").length).toBeGreaterThan(0);
  expect(screen.getAllByText("OOMKilled").length).toBeGreaterThan(0);
});
function workerTasks() {
  const worker = screen.getByRole("button", { name: "worker-b" }).closest("article")!;
  const value = within(worker).getByText("Tasks in RUNNING state").nextElementSibling!;
  return value.childElementCount ? Array.from(value.children, (element) => element.textContent) : [value.textContent];
}
it("reports Ray 2.52.1 dropped task-status events when no running rows were returned", async () => {
  const fetcher = mockConnection({ rayVersion: "2.52.1", taskResult: droppedTaskEventsResult });
  render(<RayPage view="workers" />);
  await screen.findByText("Ray tasks · 0 running tasks returned. Ray reports 726,977 dropped task-status events.");
  const request = fetcher.mock.calls.find(([path]) => path.startsWith("/api-kube" + proxy + "/api/v0/tasks?"));
  const params = new URLSearchParams(request?.[0].split("?")[1]);
  expect(params.get("limit")).toBe("1000");
  expect(params.get("filter_keys")).toBe("state");
  expect(params.get("filter_predicates")).toBe("=");
  expect(params.get("filter_values")).toBe("RUNNING");
  expect(workerTasks()).toEqual(["unknown (incomplete activity data)"]);
});
it.each([0, 42])("shows no task gap for zero matches with %i task records before filtering", async (total) => {
  mockConnection({
    rayVersion: "2.52.1",
    taskResult: { ...state([]).data.result, total, num_after_truncation: total },
  });
  render(<RayPage view="workers" />);
  await waitFor(() => expect(workerTasks()).toEqual(["none reported"]));
  expect(screen.queryByText(/^Ray tasks ·/)).toBeNull();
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
  render(<RayPage view="workers" />);
  await screen.findByText(
    "Ray tasks · 1,000 of 1,001 matching tasks returned. Ray reports 7 dropped task-status events.",
  );
  expect(workerTasks()).toEqual(["step-0 · job 01000000", "unknown (incomplete activity data)"]);
});
it("surfaces nonempty warning text from Ray", async () => {
  mockConnection({
    taskResult: {
      ...state([]).data.result,
      partial_failure_warning: "Task data is incomplete.",
      warnings: ["", " ", "Some task events are unavailable."],
    },
  });
  render(<RayPage view="workers" />);
  await screen.findByText(
    "Ray tasks · 0 running tasks returned. Task data is incomplete. · Some task events are unavailable.",
  );
  expect(workerTasks()).toEqual(["unknown (incomplete activity data)"]);
});
it("keeps task evidence incomplete when counters are missing", async () => {
  mockConnection({ rayVersion: "2.52.1", taskResult: { total: 726977, result: [] } });
  render(<RayPage view="workers" />);
  await screen.findByText(
    "Ray tasks · 0 running tasks returned. Ray task counters are incomplete. Ray reports total = 726,977.",
  );
  expect(workerTasks()).toEqual(["unknown (incomplete activity data)"]);
});
it.each(["2.53.0", null])("reports raw counters when the runtime version is %s", async (rayVersion) => {
  mockConnection({ rayVersion, taskResult: droppedTaskEventsResult });
  render(<RayPage />);
  await screen.findByText(
    "Ray tasks · 0 running tasks returned. Ray reports total = 726,977, num_after_truncation = 0, num_filtered = 0.",
  );
});
it("registers each Ray resource as a native child of the Ray sidebar entry", () => {
  const extension = new RayRenderer({} as ConstructorParameters<typeof RayRenderer>[0]);
  const menus = extension.clusterPageMenus.filter((menu) => menu.parentId === "ray");
  expect(menus.map((menu) => menu.title)).toEqual([
    "RayClusters",
    "Jobs",
    "Workers",
    "Nodes",
    "Actors",
    "Tasks",
    "Serve replicas",
  ]);
  expect(menus.map((menu) => menu.target?.pageId)).toEqual(extension.clusterPages.map((page) => page.id));
  expect(new Set(extension.clusterPages.map((page) => page.id)).size).toBe(menus.length);
});
it.each([
  ["Nodes", "192.0.2.11"],
  ["Actors", "actor-cpu"],
  ["Tasks", "task-b"],
  ["Serve replicas", "r1"],
])("opens a searchable %s results page from its sidebar registration", async (title, id) => {
  mockConnection();
  const extension = new RayRenderer({} as ConstructorParameters<typeof RayRenderer>[0]);
  const menu = extension.clusterPageMenus.find((entry) => entry.title === title);
  const Page = extension.clusterPages.find((page) => page.id === menu?.target?.pageId)!.components.Page;
  render(<Page params={{}} />);
  expect(screen.getByRole("heading", { name: title, level: 1 })).toBeTruthy();
  expect(await screen.findByRole("rowheader", { name: new RegExp(id.replaceAll(".", "\\.")) })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Search rows"), { target: { value: "no such record" } });
  expect(screen.getByText("No rows match the search.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Search rows"), { target: { value: id } });
  expect(screen.getAllByRole("rowheader")).toHaveLength(1);
});
it("keeps dropped task-status events visible on the Tasks page", async () => {
  mockConnection({ rayVersion: "2.52.1", taskResult: droppedTaskEventsResult });
  render(<RayPage view="tasks" />);
  const gaps = await screen.findByRole("complementary", { name: "Evidence gaps" });
  expect(
    within(gaps).getByText("Ray tasks · 0 running tasks returned. Ray reports 726,977 dropped task-status events."),
  ).toBeTruthy();
  expect(screen.getByText("No rows in the available evidence.")).toBeTruthy();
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
it("remembers the selected RayCluster when another sidebar page mounts", async () => {
  const read = fixture();
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path.includes("/rayclusters?")) {
      return Response.json({
        items: [clusterRow, { ...clusterRow, metadata: { ...clusterRow.metadata, uid: "other", name: "other" } }],
      });
    }
    return Response.json(await read(path.slice("/api-kube".length), init.signal!));
  });
  const clusters = render(<RayPage view="clusters" />);
  await screen.findByRole("option", { name: "lab / other" });
  fireEvent.change(screen.getByLabelText("RayCluster"), { target: { value: "other" } });
  clusters.unmount();
  render(<RayPage view="tasks" />);
  await screen.findByRole("option", { name: "lab / other" });
  expect((screen.getByLabelText("RayCluster") as HTMLSelectElement).value).toBe("other");
});
