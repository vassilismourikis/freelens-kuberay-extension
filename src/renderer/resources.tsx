import { useState } from "react";
import type { RayData } from "./data";
import type { RayView } from "./navigation";
import { fmt, Status, unknown } from "./ui";

type ResourceView = Exclude<RayView, "clusters" | "jobs" | "workers">;

const resources = {
  nodes: { columns: ["Node", "Node IP", "Node ID", "Started", "Ended"], empty: "No Ray nodes returned." },
  actors: { columns: ["Actor", "Job ID", "Node ID", "Required resources"], empty: "No live actors returned." },
  tasks: { columns: ["Task", "Job ID", "Node ID"], empty: "No running tasks returned." },
  serve: {
    columns: ["Replica", "Application", "Deployment", "Actor ID", "Node ID"],
    empty: "No Serve replicas returned.",
  },
};

type ResourceRow = { name?: string; id?: string; state?: string; values: (string | undefined)[] };

function resourceRows(view: ResourceView, ray?: RayData): ResourceRow[] {
  if (!ray) return [];
  switch (view) {
    case "nodes":
      return ray.nodes.items.map((n) => ({
        name: n.name ?? n.ip ?? n.id,
        state: n.state,
        values: [n.ip, n.id, fmt(n.start), n.end ? fmt(n.end) : undefined],
      }));
    case "actors":
      return ray.actors.items.map((a) => ({
        name: a.name,
        id: a.id,
        state: a.state,
        values: [a.job, a.node, a.resources],
      }));
    case "tasks":
      return ray.tasks.items.map((t) => ({
        name: t.name,
        id: t.id,
        state: t.state,
        values: [t.job, t.node],
      }));
    case "serve":
      return ray.serve.items.map((r) => ({
        name: r.id,
        state: r.state,
        values: [r.app, r.deployment, r.actor, r.node],
      }));
  }
}

export function Resources({ view, ray, busy }: { view: ResourceView; ray?: RayData; busy: boolean }) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const entries = resourceRows(view, ray);
  const visible = entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => {
      const fields = [entry.name, entry.id, entry.state, ...entry.values];
      return !needle || fields.some((value) => value?.toLowerCase().includes(needle));
    });
  const resource = resources[view];
  const source = ray?.[view];

  if (!source) return busy ? null : <p className="ray-empty">Ray dashboard data is unavailable.</p>;
  if (!entries.length) {
    return <p className="ray-empty">{source.issue ? "No rows in the available evidence." : resource.empty}</p>;
  }

  return (
    <section className="ray-section" aria-label="Resource results">
      <div className="ray-toolbar">
        <label>
          Search rows
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <p aria-live="polite">
          {visible.length.toLocaleString()} of {entries.length.toLocaleString()} returned rows
        </p>
      </div>
      {visible.length ? (
        <div className="ray-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">{resource.columns[0]}</th>
                <th scope="col">State</th>
                {resource.columns.slice(1).map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map(({ entry: { name, id, state, values }, index }) => (
                <tr key={index}>
                  <th scope="row">
                    {name ?? id ?? unknown}
                    {name && id && name !== id && <small>{id}</small>}
                  </th>
                  <td>
                    <Status value={state} />
                  </td>
                  {values.map((cell, i) => (
                    <td key={i}>{cell ?? unknown}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="ray-empty">No rows match the search.</p>
      )}
    </section>
  );
}
