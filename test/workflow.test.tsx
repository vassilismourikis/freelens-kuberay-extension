// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RayPage } from "../src/renderer/page";
import { clusterRow, fixture, proxy } from "./fixtures";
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
