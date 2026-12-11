import { Renderer } from "@freelensapp/extensions";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { checkPodIdentity, podPath } from "./data";
import type { KubeData, RayData } from "./data";
import { activity, jobsFor, nodeForJob, snapshot, versionHint } from "./evidence";
import { JobLogs, PodLogs } from "./logs";
import type { Cluster, Job, Pod, container } from "./schema";
import { fmt, Status, unknown } from "./ui";

type Snapshot = ReturnType<typeof snapshot>;
export type IdleSample = { ms: number; at: number };
type ViewProps = { c: Cluster; k: KubeData; ray?: RayData; previousIdle?: Map<string, IdleSample> };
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
      await checkPodIdentity(p, ctl.signal);
      ctl.signal.throwIfAborted();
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
export function Clusters({ c, k, ray, busy }: ViewProps & { busy: boolean }) {
  const heads = k.pods.items.filter((p) => p.labels["ray.io/node-type"] === "head");
  const head = c.head ? heads.find((p) => p.name === c.head) : heads.length === 1 ? heads[0] : undefined;
  const workers = k.pods.items.filter((p) => p.labels["ray.io/node-type"] === "worker" && !p.deleted);
  const ready = workers.filter((p) => p.ready).length;
  const metrics = [
    ["Worker pods ready", k.pods.issue ? ready : `${ready} / ${workers.length}`, k.pods.issue && "Partial pod data"],
    [
      "Failed jobs observed",
      jobsFor(k, ray).filter((job) => job.status === "FAILED").length,
      !ray || ray.jobs.issue || k.jobs.issue ? "Partial job data" : undefined,
    ],
    ["Running task rows", ray?.tasks.items.length, ray?.tasks.issue && "Partial task data"],
    ["Live actor rows", ray?.actors.items.length, ray?.actors.issue && "Partial actor data"],
  ] as const;
  return (
    <>
      <dl className="ray-metrics" aria-label="Cluster summary">
        {metrics.map(([label, count, note]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{typeof count === "number" ? count.toLocaleString() : (count ?? "—")}</dd>
            {(note || count === undefined) && (
              <dd className="ray-metric-note">{note || (busy ? "Reading dashboard" : "Unavailable")}</dd>
            )}
          </div>
        ))}
      </dl>
      <section className="ray-panel">
        <h2>Cluster configuration</h2>
        <Facts
          values={{
            Namespace: c.ns,
            "Ray version (spec)": c.version,
            "Dashboard runtime version": ray?.version.items[0],
            "Head pod": c.head ?? head?.name,
            "Dashboard Service proxy": k.proxy?.split("/services/")[1]?.split("/")[0] ?? unknown,
            "In-tree autoscaling": c.autoscaling === undefined ? unknown : c.autoscaling ? "enabled" : "disabled",
            "Cluster idle timeout": sec(c.idle),
          }}
        />
        {head && <PodLogs pod={head} title="head pod logs" />}
      </section>
      <h2>Worker groups</h2>
      {!c.groups.length ? (
        <p className="ray-empty">No worker groups configured.</p>
      ) : (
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
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {c.groups.map((g, i) => (
                <tr key={i}>
                  <th scope="row">{g.name ?? unknown}</th>
                  <td>{g.min ?? unknown}</td>
                  <td>{g.max ?? unknown}</td>
                  <td>
                    {k.pods.issue
                      ? unknown
                      : workers.filter((p) => p.labels["ray.io/group"] === g.name && p.ready).length}
                  </td>
                  <td>{gpu(g.containers)}</td>
                  <td>{sec(g.idle)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
              <th key={h} scope="col">
                {h}
              </th>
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
function JobDetail({ job, k, ray, evidence }: ViewProps & { job: Job; evidence: Snapshot }) {
  const match = evidence.matches.get(job.key)!;
  const p = match.pod;
  const incarnation = nodeForJob(job, p, evidence.nodes);
  const stats = p && incarnation ? ray?.summary.items.find((s) => s.id === incarnation.id) : undefined;
  return (
    <section className="ray-job-detail" aria-label="Job evidence">
      <h2>{job.submission ?? job.id ?? job.cr}</h2>
      <Facts
        values={{
          Started: fmt(job.start),
          [job.status === "FAILED" ? "Failure time" : "Ended"]: fmt(job.end),
          "Driver pod": p ? <PodLink p={p} /> : "driver pod unknown",
          "Driver exit code": job.exit,
        }}
      />
      {k.proxy && job.submission && job.type !== "DRIVER" && <JobLogs proxy={k.proxy} submission={job.submission} />}
      {p && <PodLogs pod={p} title="driver pod logs" />}
      {p && (
        <>
          <h3>Container terminations</h3>
          <Containers p={p} />
        </>
      )}
      <details className="ray-disclosure">
        <summary>Job and driver details</summary>
        <Facts
          values={{
            "Submission ID": job.submission,
            "Ray job ID": job.id,
            "KubeRay RayJob": job.cr ?? "no confirmed link",
            "RayJob deployment status": job.deployment,
            "Driver Ray node ID": job.node,
            "Ray node started": fmt(incarnation?.start),
            "Ray node ended": fmt(incarnation?.end),
            "Ray driver IP": job.ip,
            "Entrypoint agent IP": job.agentIp,
            "Driver PID": job.pid,
            "Pod UID": p?.uid,
            "Pod created": fmt(p?.created),
            "Pod match evidence": match.evidence,
          }}
        />
        <h3>Entrypoint</h3>
        <pre>{job.entry ?? unknown}</pre>
        <h3>Node object-store measurement</h3>
        <p>
          {stats?.used !== undefined ? (
            <>
              {fmt(stats.sampled)} · {bytes(stats.used)} used of {bytes(stats.capacity)}
            </>
          ) : (
            "Object-store usage unknown for the matched node."
          )}
          {stats?.used !== undefined && stats.capacity
            ? ` (${Math.round((100 * stats.used) / stats.capacity)}% occupied)`
            : ""}
        </p>
      </details>
    </section>
  );
}
export function Jobs(props: ViewProps & { busy: boolean }) {
  const evidence = useMemo(() => snapshot(props.c, props.k, props.ray), [props.c, props.k, props.ray]);
  const all = evidence.jobs,
    [filter, setFilter] = useState("ALL"),
    [query, setQuery] = useState(""),
    [key, setKey] = useState("");
  const needle = query.trim().toLowerCase();
  const items = all.filter((j) => {
    const pod = evidence.matches.get(j.key)?.pod?.name;
    return (
      (filter === "ALL" || j.status === filter) &&
      (!needle || [j.submission, j.id, j.cr, pod].some((value) => value?.toLowerCase().includes(needle)))
    );
  });
  return (
    <section className="ray-section" aria-label="Job results">
      <div className="ray-toolbar">
        <label>
          Search jobs
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <label>
          Status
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
              <option key={s} value={s}>
                {s === "ALL" ? "All statuses" : s}
              </option>
            ))}
          </select>
        </label>
        <p aria-live="polite">
          {items.length.toLocaleString()} of {all.length.toLocaleString()} jobs shown
        </p>
      </div>
      {items.length ? (
        <div className="ray-scroll">
          <table>
            <thead>
              <tr>
                {["Job", "Status", "Driver pod", "Started", "Source"].map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((j) => (
                <Fragment key={j.key}>
                  <tr data-selected={j.key === key || undefined}>
                    <th scope="row">
                      <button
                        className="ray-link"
                        aria-expanded={j.key === key}
                        onClick={() => setKey(j.key === key ? "" : j.key)}
                      >
                        {j.submission ?? j.id ?? j.cr}
                      </button>
                      {j.submission && j.id && <small>{j.id}</small>}
                    </th>
                    <td>
                      <Status value={j.status} />
                    </td>
                    <td>{evidence.matches.get(j.key)?.pod?.name ?? unknown}</td>
                    <td>{fmt(j.start)}</td>
                    <td>{j.cr ? "RayJob · " + j.cr : j.type}</td>
                  </tr>
                  {j.key === key && (
                    <tr className="ray-expanded-row">
                      <td colSpan={5}>
                        <JobDetail {...props} job={j} evidence={evidence} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        !props.busy && (
          <p className="ray-empty">
            {!props.ray || props.ray.jobs.issue || props.k.jobs.issue
              ? "No matching jobs in available evidence."
              : "No matching jobs."}
          </p>
        )
      )}
    </section>
  );
}
function Observed({ rows, incomplete }: { rows: (string | undefined)[]; incomplete: boolean }) {
  const items = rows.filter(Boolean);
  if (!items.length && !incomplete) return "none reported";
  return (
    <>
      {items.length > 0 && (
        <ul className="ray-activity-list">
          {items.slice(0, 3).map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      )}
      {items.length > 3 && (
        <details>
          <summary>{items.length - 3} more</summary>
          <ul className="ray-activity-list">
            {items.slice(3).map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </details>
      )}
      {incomplete && <small className="ray-incomplete">unknown (incomplete activity data)</small>}
    </>
  );
}
function Worker({ p, c, k, ray, evidence, previousIdle }: { p: Pod; evidence: Snapshot } & ViewProps) {
  const a = activity(p, c, k, ray, evidence),
    group = c.groups.find((g) => g.name === p.labels["ray.io/group"]);
  const previous = a.n && previousIdle?.get(p.uid + "/" + a.n.id);
  const events = k.events.items.filter((e) => e.uid === p.uid).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return (
    <article className="ray-panel ray-worker">
      <header className="ray-worker-header">
        <h3>
          <PodLink p={p} />
        </h3>
        <Status value={p.phase} />
      </header>
      {p.phase === "Pending" && (
        <section className="ray-notice">
          <h4>Scheduling evidence</h4>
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
          "Kubernetes GPU requests": gpu([...p.containers, ...p.extraRequests]),
          "Measured GPU utilization":
            a.stats?.devices
              .filter((d) => d.utilization !== undefined)
              .map((d) => "device " + d.index + " · " + d.utilization + "%")
              .join(", ") || unknown,
          "Ray logical resource usage": a.stats?.logical,
          "Observed idle duration": a.idle === undefined ? unknown : a.idle + " ms",
          "Configured idle timeout": sec(group?.idle ?? c.idle),
        }}
      />
      <h4>Observed activity</h4>
      <Facts
        values={{
          "Active drivers": (
            <Observed rows={a.knownDrivers.map((j) => j.submission ?? j.id)} incomplete={a.unknownDrivers} />
          ),
          "Live actors": (
            <Observed
              rows={a.actors.map((x) =>
                [x.name, x.id, "job " + (x.job ?? unknown), x.resources ?? "resources unknown"].join(" · "),
              )}
              incomplete={a.missing("actors")}
            />
          ),
          "Tasks in RUNNING state": (
            <Observed
              rows={a.tasks.map((t) => (t.name ?? t.id) + " · job " + (t.job ?? unknown))}
              incomplete={a.missing("tasks")}
            />
          ),
          "Serve replicas": (
            <Observed
              rows={a.serve.map((r) => [r.app, r.deployment, r.id, r.actor, r.state].filter(Boolean).join(" / "))}
              incomplete={a.missing("serve")}
            />
          ),
        }}
      />
      <PodLogs pod={p} title="worker pod logs" />
      <details
        className="ray-disclosure"
        open={p.containers.some((container) => container.current || container.previous)}
      >
        <summary>Containers and terminations</summary>
        <Containers p={p} />
      </details>
      <details className="ray-disclosure">
        <summary>Node and autoscaler details</summary>
        <Facts
          values={{
            "Pod IP": p.ip,
            "Ray node ID": a.n?.id,
            "Idle timer comparison":
              a.idle !== undefined && a.idleAt && previous && a.idleAt > previous.at
                ? `${previous.ms} ms at ${fmt(previous.at)} → ${a.idle} ms at ${fmt(a.idleAt)}` +
                  (a.idle < previous.ms ? " · timer decreased. Intervening work is possible." : "")
                : "Two timed samples required",
            "Group minimum replicas": group?.min,
            "Object-store bytes used": bytes(a.stats?.used),
            "Node metrics sampled": fmt(a.stats?.sampled),
          }}
        />
      </details>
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
      {!workers.length && (
        <p className="ray-empty">{k.pods.issue ? "No workers in the available pod data." : "No worker pods found."}</p>
      )}
      {(
        [
          ["Pending workers", pending],
          ["Running workers requesting GPUs", holding],
          ["Other workers", rest],
        ] as const
      )
        .filter(([, list]) => list.length)
        .map(([label, list]) => (
          <section className="ray-section" key={label}>
            <h2>
              {label} <small>{list.length.toLocaleString()}</small>
            </h2>
            {list.map((p) => (
              <Worker key={p.uid} p={p} evidence={evidence} {...props} />
            ))}
          </section>
        ))}
      <details className="ray-panel">
        <summary>Idle scale-down and Ray version</summary>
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
        <p>A live CPU-only actor can keep a GPU worker busy.</p>
      </details>
    </>
  );
}
