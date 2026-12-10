import { Renderer } from "@freelensapp/extensions";
import { useEffect, useMemo, useRef, useState } from "react";
import { podPath, readCluster } from "./data";
import type { KubeData, RayData } from "./data";
import { activity, nodeForJob, snapshot, versionHint } from "./evidence";
import { obj } from "./schema";
import type { Cluster, Job, Pod, container } from "./schema";

type Snapshot = ReturnType<typeof snapshot>;
export type IdleSample = { ms: number; at: number };
type ViewProps = { c: Cluster; k: KubeData; ray?: RayData; previousIdle?: Map<string, IdleSample> };
const unknown = "unknown";
const fmt = (ms?: number) => (ms ? new Date(ms).toISOString().replace("T", " ").replace("Z", " UTC") : unknown);
const sec = (s?: number) => (s === undefined ? unknown : s + " s");
const bytes = (n?: number) => (n === undefined ? unknown : n.toLocaleString() + " B");
function gpu(containers: ReturnType<typeof container>[]) {
  return (
    containers
      .flatMap((c) =>
        c.gpu.map((r) => r.amount + " " + r.key + " (" + c.name + (r.fromLimit ? ", from limit" : "") + ")"),
      )
      .join(", ") || "none declared"
  );
}
function Facts({ values }: { values: Record<string, React.ReactNode> }) {
  return (
    <dl className="ray-facts">
      {Object.entries(values).map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v ?? unknown}</dd>
        </div>
      ))}
    </dl>
  );
}
export function PodLink({ p }: { p: Pod }) {
  const request = useRef<AbortController | null>(null),
    [issue, setIssue] = useState("");
  useEffect(() => () => request.current?.abort(), [p.uid]);
  async function open() {
    request.current?.abort();
    const ctl = new AbortController();
    request.current = ctl;
    setIssue("");
    try {
      const row = obj(await readCluster(podPath(p), ctl.signal));
      ctl.signal.throwIfAborted();
      if (obj(row.metadata).uid !== p.uid) {
        setIssue("Pod identity changed. Refresh this view.");
        return;
      }
      Renderer.Navigation.showDetails(podPath(p));
    } catch (e) {
      if (!ctl.signal.aborted) setIssue(e instanceof Error ? e.message : "Pod unavailable");
    }
  }
  return (
    <span>
      <button className="ray-link" onClick={() => void open()} title="Open native pod details">
        {p.name}
      </button>
      {issue && <small role="alert">{issue}</small>}
    </span>
  );
}
export function Clusters({ c, k, ray }: ViewProps) {
  const heads = k.pods.items.filter((p) => p.labels["ray.io/node-type"] === "head");
  return (
    <>
      <h2>Cluster configuration</h2>
      <Facts
        values={{
          Namespace: c.ns,
          "Ray version (spec)": c.version,
          "Dashboard runtime version": ray?.version.items[0],
          "Head pod": c.head ?? (heads.length === 1 ? heads[0].name : unknown),
          "Dashboard Service proxy": k.proxy?.split("/services/")[1]?.split("/")[0] ?? unknown,
          "In-tree autoscaling": c.autoscaling === undefined ? unknown : c.autoscaling ? "enabled" : "disabled",
          "Cluster idle timeout": sec(c.idle),
        }}
      />
      <h3>Worker groups</h3>
      <div className="ray-scroll">
        <table>
          <thead>
            <tr>
              {[
                "Group",
                "Minimum",
                "Maximum",
                "Ready pods",
                "Kubernetes GPU requests per pod",
                "Group idle timeout",
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {c.groups.map((g, i) => (
              <tr key={i}>
                <td>{g.name}</td>
                <td>{g.min ?? unknown}</td>
                <td>{g.max ?? unknown}</td>
                <td>
                  {k.pods.issue
                    ? unknown
                    : k.pods.items.filter(
                        (p) =>
                          p.labels["ray.io/node-type"] === "worker" &&
                          p.labels["ray.io/group"] === g.name &&
                          p.ready &&
                          !p.deleted,
                      ).length}
                </td>
                <td>{gpu(g.containers)}</td>
                <td>{sec(g.idle)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
function Containers({ p }: { p: Pod }) {
  return (
    <div className="ray-scroll">
      <table>
        <thead>
          <tr>
            {["Container", "Memory limit", "Restarts", "Current termination", "Previous termination"].map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {p.containers.map((c, i) => (
            <tr key={c.name ?? i}>
              <td>
                {c.name}
                {i === 0 ? " (Ray container)" : ""}
              </td>
              <td>{c.memory ?? "no limit declared"}</td>
              <td>{c.restarts ?? unknown}</td>
              {[c.current, c.previous].map((t, j) => (
                <td key={j}>
                  {t ? (
                    <>
                      <strong>{t.reason ?? unknown}</strong> · exit {t.code ?? unknown}
                      <br />
                      {fmt(t.finished)}
                    </>
                  ) : (
                    "no termination recorded"
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function JobDetail({ job, ray, evidence }: ViewProps & { job: Job; evidence: Snapshot }) {
  const match = evidence.matches.get(job.key)!;
  const p = match.pod;
  const incarnation = nodeForJob(job, p, evidence.nodes);
  const stats = p && incarnation ? ray?.summary.items.find((s) => s.id === incarnation.id) : undefined;
  return (
    <section className="ray-detail" aria-label="Job evidence">
      <h3>{job.submission ?? job.id ?? job.cr}</h3>
      <Facts
        values={{
          "Job status": job.status,
          "Submission ID": job.submission,
          "Ray job ID": job.id,
          "KubeRay RayJob": job.cr ?? "no confirmed link",
          "RayJob deployment status": job.deployment,
          "Ray job started": fmt(job.start),
          [job.status === "FAILED" ? "Ray failure time" : "Ray job ended"]: fmt(job.end),
          "Driver Ray node ID": job.node,
          "Ray node started": fmt(incarnation?.start),
          "Ray node ended": fmt(incarnation?.end),
          "Ray driver IP": job.ip,
          "Entrypoint agent IP": job.agentIp,
          "Driver PID": job.pid,
          "Driver exit code": job.exit,
          "Driver pod": p ? <PodLink p={p} /> : "driver pod unknown",
          "Pod match evidence": match.evidence,
        }}
      />
      <h4>Entrypoint</h4>
      <pre>{job.entry ?? unknown}</pre>
      {p && (
        <>
          <h4>Kubernetes container evidence</h4>
          <p>
            Pod UID <code>{p.uid}</code> · created {fmt(p.created)}. Open the pod name to inspect its native detail
            drawer.
          </p>
          <Containers p={p} />
        </>
      )}
      <h4>Object-store measurement</h4>
      <p>
        {stats?.used !== undefined ? (
          <>
            Node sample {fmt(stats.sampled)} · {bytes(stats.used)} used of {bytes(stats.capacity)}
            {stats.capacity ? " (" + Math.round((100 * stats.used) / stats.capacity) + "% occupied)" : ""}. This sample
            describes node object-store occupancy at collection time.
          </>
        ) : (
          "Object-store usage unknown for the matched node."
        )}
      </p>
    </section>
  );
}
export function Jobs(props: ViewProps) {
  const evidence = useMemo(() => snapshot(props.c, props.k, props.ray), [props.c, props.k, props.ray]);
  const all = evidence.jobs,
    [filter, setFilter] = useState("ALL"),
    [key, setKey] = useState("");
  const items = all.filter((j) => filter === "ALL" || j.status === filter);
  const selected = items.find((j) => j.key === key);
  return (
    <>
      <div className="ray-line">
        <h2>Jobs</h2>
        <label>
          Status{" "}
          <select
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setKey("");
            }}
          >
            {Array.from(
              new Set(["ALL", "RUNNING", "FAILED", ...all.map((j) => j.status).filter((s): s is string => !!s)]),
            ).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      {items.length ? (
        <div className="ray-scroll">
          <table>
            <thead>
              <tr>
                {["Submission / job", "Status", "Ray job ID", "Source", "Driver pod"].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((j) => (
                <tr key={j.key} aria-selected={j.key === key}>
                  <td>
                    <button className="ray-link" onClick={() => setKey(j.key)}>
                      {j.submission ?? j.id ?? j.cr}
                    </button>
                  </td>
                  <td>{j.status ?? unknown}</td>
                  <td>{j.id ?? unknown}</td>
                  <td>{j.cr ? "RayJob · " + j.cr : j.type}</td>
                  <td>{evidence.matches.get(j.key)?.pod?.name ?? "driver pod unknown"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>
          {!props.ray || props.ray.jobs.issue || props.k.jobs.issue
            ? "No matching jobs in available evidence."
            : "No matching jobs."}
        </p>
      )}
      {selected && <JobDetail {...props} job={selected} evidence={evidence} />}
    </>
  );
}
function observed(items: (string | undefined)[], incomplete: boolean) {
  return (
    [items.filter(Boolean).join(" · "), incomplete ? "unknown (incomplete activity data)" : ""]
      .filter(Boolean)
      .join(" · ") || "none reported"
  );
}
function Worker({ p, c, k, ray, evidence, previousIdle }: { p: Pod; evidence: Snapshot } & ViewProps) {
  const a = activity(p, c, k, ray, evidence),
    group = c.groups.find((g) => g.name === p.labels["ray.io/group"]);
  const previous = a.n && previousIdle?.get(p.uid + "/" + a.n.id);
  const events = k.events.items.filter((e) => e.uid === p.uid).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return (
    <article className="ray-worker">
      <h3>
        <PodLink p={p} /> <span>{p.phase ?? unknown}</span>
      </h3>
      {p.phase === "Pending" && (
        <section className="ray-event">
          <h4>GPU scheduling evidence</h4>
          {events.length ? (
            events.map((e, i) => (
              <p key={i}>
                <strong>{e.reason}</strong> · {e.source ?? unknown} · {fmt(e.at)}
                <br />
                {e.message}
              </p>
            ))
          ) : (
            <p>{k.events.issue ?? "No retained FailedScheduling event for this pod UID. Events may have expired."}</p>
          )}
          {p.scheduled && <p>PodScheduled condition · {p.scheduled}</p>}
        </section>
      )}
      <Facts
        values={{
          "Worker group": p.labels["ray.io/group"],
          "Pod IP": p.ip,
          "Ray node ID": a.n?.id,
          "Kubernetes GPU requests": gpu([...p.containers, ...p.extraRequests]),
          "Ray logical resource usage": a.stats?.logical,
          "Measured GPU utilization":
            a.stats?.devices
              .filter((d) => d.utilization !== undefined)
              .map((d) => "device " + d.index + " · " + d.utilization + "%")
              .join(", ") || unknown,
          "Active drivers": observed(
            a.knownDrivers.map((j) => j.submission ?? j.id),
            a.unknownDrivers,
          ),
          "Live actors · Ray logical requirements": observed(
            a.actors.map((x) =>
              [x.name, x.id, "job " + (x.job ?? unknown), x.resources ?? "resources unknown"].join(" · "),
            ),
            a.missing("actors"),
          ),
          "Tasks in RUNNING state": observed(
            a.tasks.map((t) => (t.name ?? t.id) + " · job " + (t.job ?? unknown)),
            a.missing("tasks"),
          ),
          "Serve replicas": observed(
            a.serve.map((r) => [r.app, r.deployment, r.id, r.actor, r.state].filter(Boolean).join(" / ")),
            a.missing("serve"),
          ),
          "Observed idle duration": a.idle === undefined ? unknown : a.idle + " ms",
          "Idle timer comparison":
            a.idle !== undefined && a.idleAt && previous && a.idleAt > previous.at
              ? previous.ms +
                " ms at " +
                fmt(previous.at) +
                " → " +
                a.idle +
                " ms at " +
                fmt(a.idleAt) +
                (a.idle < previous.ms ? " · timer decreased; intervening work is possible" : "")
              : "two timed samples required",
          "Configured idle timeout": sec(group?.idle ?? c.idle),
          "Group minimum replicas": group?.min,
          "Object-store bytes used": bytes(a.stats?.used),
          "Node metrics sampled": fmt(a.stats?.sampled),
        }}
      />
      <Containers p={p} />
    </article>
  );
}
export function Workers(props: ViewProps) {
  const { c, k, ray } = props,
    evidence = useMemo(() => snapshot(c, k, ray), [c, k, ray]);
  const version = ray?.version.items[0] ?? c.version;
  const workers = k.pods.items.filter((p) => p.labels["ray.io/node-type"] === "worker");
  const pending = workers.filter((p) => p.phase === "Pending"),
    others = workers.filter((p) => p.phase !== "Pending");
  const holding = others.filter(
    (p) =>
      p.phase === "Running" &&
      [...p.containers, ...p.extraRequests].some((c) => c.gpu.some((g) => parseFloat(g.amount) > 0)),
  );
  const rest = others.filter((p) => !holding.includes(p));
  return (
    <>
      <h2>Workers</h2>
      <p>
        Compare the scheduler event with each running pod’s Kubernetes GPU request and Ray activity. A live CPU-only
        actor can keep a GPU worker busy.
      </p>
      <section className="ray-detail">
        <h3>Idle scale-down</h3>
        <p>
          <strong>
            Version evidence · {version ?? unknown} ({ray?.version.items[0] ? "dashboard runtime" : "RayCluster spec"})
          </strong>{" "}
          {versionHint(version)}{" "}
          <a href="https://github.com/ray-project/ray/issues/60546" target="_blank" rel="noreferrer">
            Upstream issue #60546
          </a>
        </p>
        <p>
          For observed symptoms, compare the worker’s measured idle duration with its group timeout, minimum replicas
          and live workloads. An absent timer leaves resets unverified.
        </p>
      </section>
      {(
        [
          ["Pending workers", pending],
          ["Running workers requesting GPUs", holding],
          ["Other workers", rest],
        ] as const
      ).map(([label, list]) => (
        <section key={label}>
          <h3>{label}</h3>
          {list.length ? (
            list.map((p) => <Worker key={p.uid} p={p} evidence={evidence} {...props} />)
          ) : (
            <p>{k.pods.issue ? unknown : "None observed."}</p>
          )}
        </section>
      ))}
    </>
  );
}
