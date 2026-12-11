import { Renderer } from "@freelensapp/extensions";
import { Component, useEffect, useRef, useState } from "react";
import { discover, kubernetes, rayData, readCluster } from "./data";
import type { KubeData, RayData, Source } from "./data";
import type { Cluster } from "./schema";
import { activity, snapshot } from "./evidence";
import { rayViews } from "./navigation";
import type { RayView } from "./navigation";
import { Resources } from "./resources";
import type { IdleSample } from "./views";
import { Clusters, Jobs, Workers } from "./views";

class Boundary extends Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <p role="alert">Ray evidence could not be displayed. Reopen the Ray page to retry.</p>
    ) : (
      this.props.children
    );
  }
}
const viewSources: Record<RayView, string[]> = {
  clusters: ["Pods", "RayJobs", "Head Service", "Ray jobs", "Ray nodes", "Ray actors", "Ray tasks", "Ray version"],
  jobs: ["Pods", "RayJobs", "Head Service", "Ray jobs", "Ray nodes", "Ray summary"],
  workers: [
    "Pods",
    "Scheduler events",
    "Head Service",
    "Ray jobs",
    "Ray nodes",
    "Ray actors",
    "Ray tasks",
    "Ray serve",
    "Ray idle",
    "Ray summary",
    "Ray version",
  ],
  nodes: ["Head Service", "Ray nodes"],
  actors: ["Head Service", "Ray actors"],
  tasks: ["Head Service", "Ray tasks"],
  serve: ["Head Service", "Ray serve"],
};

function Workspace({ c, view }: { c: Cluster; view: RayView }) {
  const [k, setK] = useState<KubeData>(),
    [ray, setRay] = useState<RayData>(),
    [busy, setBusy] = useState(true);
  const latestIdle = useRef(new Map<string, IdleSample>());
  const [previousIdle, setPreviousIdle] = useState(new Map<string, IdleSample>());
  const [failure, setFailure] = useState("");
  useEffect(() => {
    const ctl = new AbortController();
    setBusy(true);
    setFailure("");
    async function load() {
      const result = await kubernetes(readCluster, c, ctl.signal);
      ctl.signal.throwIfAborted();
      setK(result);
      setRay(undefined);
      if (result.proxy) {
        const r = await rayData(readCluster, result.proxy, ctl.signal);
        ctl.signal.throwIfAborted();
        const current = new Map<string, IdleSample>();
        if (r.idle.items.length) {
          const evidence = snapshot(c, result, r);
          for (const p of result.pods.items) {
            const a = activity(p, c, result, r, evidence);
            if (a.n && a.idle !== undefined && a.idleAt)
              current.set(p.uid + "/" + a.n.id, { ms: a.idle, at: a.idleAt });
          }
        }
        setPreviousIdle(latestIdle.current);
        latestIdle.current = current;
        setRay(r);
      }
    }
    void load()
      .catch(() => {
        if (!ctl.signal.aborted) setFailure("Cluster data unavailable");
      })
      .finally(() => {
        if (!ctl.signal.aborted) setBusy(false);
      });
    return () => ctl.abort();
  }, [c]);
  const issues = Object.entries({
    Pods: k?.pods.issue,
    RayJobs: k?.jobs.issue,
    "Scheduler events": k?.events.issue,
    "Head Service": k?.serviceIssue,
    ...Object.fromEntries(Object.entries(ray ?? {}).map(([name, value]) => ["Ray " + name, value.issue])),
  }).filter(([source, issue]) => issue && viewSources[view].includes(source));
  return (
    <>
      {busy && <p role="status">{k ? "Reading Ray dashboard…" : "Reading Kubernetes resources…"}</p>}
      {failure && <p role="alert">{failure}</p>}
      {issues.length > 0 && (
        <aside className="ray-notice" aria-label="Evidence gaps">
          <strong>Evidence gaps</strong>
          <ul>
            {issues.map(([source, why]) => (
              <li key={source}>
                {source} · {why}
              </li>
            ))}
          </ul>
        </aside>
      )}
      {k &&
        (view === "clusters" ? (
          <Clusters c={c} k={k} ray={ray} busy={busy} />
        ) : view === "jobs" ? (
          <Jobs c={c} k={k} ray={ray} busy={busy} />
        ) : view === "workers" ? (
          <Workers c={c} k={k} ray={ray} previousIdle={previousIdle} />
        ) : (
          <Resources key={view} view={view} ray={ray} busy={busy} />
        ))}
    </>
  );
}
// The extension renderer has its own JavaScript context in each cluster frame.
const selection = { namespace: "", cluster: "" };

function Explorer({ view }: { view: RayView }) {
  const [scope, setScope] = useState(selection.namespace),
    [draft, setDraft] = useState(selection.namespace),
    [selected, setSelected] = useState(selection.cluster);
  const [data, setData] = useState<Source<Cluster>>(),
    [revision, setRevision] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    const known = Renderer.K8sApi.namespaceStore.contextNamespaces;
    void discover(readCluster, scope, known, ctl.signal)
      .then((result) => {
        if (!ctl.signal.aborted) {
          setData(result);
          setSelected((old) => (result.items.some((c) => c.uid === old) ? old : (result.items[0]?.uid ?? "")));
        }
      })
      .catch(() => {
        if (!ctl.signal.aborted) setData({ items: [], issue: "Discovery unavailable" });
      });
    return () => ctl.abort();
  }, [scope, revision]);
  const c = data?.items.find((i) => i.uid === selected);
  return (
    <>
      <header className="ray-header">
        <h1>{rayViews[view].title}</h1>
        <button onClick={() => setRevision((n) => n + 1)}>Refresh</button>
      </header>
      <div className="ray-controls">
        <label>
          RayCluster
          <select
            aria-label="RayCluster"
            value={selected}
            onChange={(e) => {
              selection.cluster = e.target.value;
              setSelected(e.target.value);
            }}
            disabled={!data?.items.length}
          >
            {!data?.items.length && <option value="">Select a cluster</option>}
            {data?.items.map((c) => (
              <option key={c.uid} value={c.uid}>
                {c.ns} / {c.name}
              </option>
            ))}
          </select>
        </label>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            selection.namespace = draft.trim();
            setData(undefined);
            setScope(selection.namespace);
            setRevision((n) => n + 1);
          }}
        >
          <label>
            Namespace
            <input
              value={draft}
              placeholder="All accessible"
              pattern="([a-z0-9]([-a-z0-9]*[a-z0-9])?)?"
              maxLength={63}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <button type="submit">Apply</button>
        </form>
      </div>
      {!data && <p role="status">Discovering RayClusters…</p>}
      {data?.issue && <aside className="ray-notice">RayCluster discovery · {data.issue}</aside>}
      {data && !data.items.length && <p>No RayClusters visible in this scope.</p>}
      {c && <Workspace key={c.uid} c={c} view={view} />}
    </>
  );
}
export function RayPage({ view = "clusters" }: { view?: RayView }) {
  const root = useRef<HTMLDivElement>(null),
    [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    const el = root.current;
    let intersecting = true;
    const visibility = () => setVisible(!document.hidden && intersecting);
    document.addEventListener("visibilitychange", visibility);
    // Freelens can retain a cluster frame while another frame is foregrounded.
    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      visibility();
    });
    if (el) observer.observe(el);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  return (
    <div ref={root} className="ray-page">
      <div className="ray-content">
        <Boundary>{visible && <Explorer view={view} />}</Boundary>
      </div>
    </div>
  );
}
