import { Renderer } from "@freelensapp/extensions";
import { Component, useEffect, useRef, useState } from "react";
import { discover, kubernetes, rayData, readCluster } from "./data";
import type { KubeData, RayData, Source } from "./data";
import type { Cluster } from "./schema";
import { activity, snapshot } from "./evidence";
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
function Workspace({ c }: { c: Cluster }) {
  const [k, setK] = useState<KubeData>(),
    [ray, setRay] = useState<RayData>(),
    [busy, setBusy] = useState(true);
  const latestIdle = useRef(new Map<string, IdleSample>());
  const [previousIdle, setPreviousIdle] = useState(new Map<string, IdleSample>());
  const [tab, setTab] = useState("Clusters"),
    [failure, setFailure] = useState("");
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
  const issues = [
    ["Pods", k?.pods.issue],
    ["RayJobs", k?.jobs.issue],
    ["Scheduler events", k?.events.issue],
    ["Head Service", k?.serviceIssue],
    ...Object.entries(ray ?? {}).map(([name, value]) => ["Ray " + name, value.issue]),
  ].filter(([, issue]) => issue);
  return (
    <>
      <nav aria-label="Ray views">
        {["Clusters", "Jobs", "Workers"].map((t) => (
          <button key={t} aria-current={t === tab ? "page" : undefined} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </nav>
      {busy && <p role="status">{k ? "Reading Ray dashboard…" : "Reading Kubernetes resources…"}</p>}
      {failure && <p role="alert">{failure}</p>}
      {issues.length > 0 && (
        <aside aria-label="Unavailable evidence">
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
        (tab === "Clusters" ? (
          <Clusters c={c} k={k} ray={ray} />
        ) : tab === "Jobs" ? (
          <Jobs c={c} k={k} ray={ray} />
        ) : (
          <Workers c={c} k={k} ray={ray} previousIdle={previousIdle} />
        ))}
    </>
  );
}
function Explorer() {
  const [scope, setScope] = useState(""),
    [draft, setDraft] = useState(""),
    [selected, setSelected] = useState("");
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
      <header>
        <h1>Ray</h1>
        <button onClick={() => setRevision((n) => n + 1)}>Refresh</button>
      </header>
      <div className="ray-controls">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setData(undefined);
            setScope(draft.trim());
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
          <button>Apply</button>
        </form>
        <label>
          RayCluster
          <select
            aria-label="RayCluster"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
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
      </div>
      {!data && <p role="status">Discovering RayClusters…</p>}
      {data?.issue && <aside>RayCluster discovery · {data.issue}</aside>}
      {data && !data.items.length && <p>No RayClusters visible in this scope.</p>}
      {c && <Workspace key={c.uid} c={c} />}
    </>
  );
}
export function RayPage() {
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
      <Boundary>{visible && <Explorer />}</Boundary>
    </div>
  );
}
