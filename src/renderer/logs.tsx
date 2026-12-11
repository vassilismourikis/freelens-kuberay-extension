import { useCallback, useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import { logDisplayLimit, podLogLines, readJobLogs, readPodLogs } from "./data";
import type { Pod } from "./schema";

type LogReader = (signal: AbortSignal) => Promise<string>;
type LogResult = { read: LogReader; revision: number } & ({ text: string; clipped: boolean } | { error: string });

function LogDisclosure({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="ray-log-disclosure">
      <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        {open ? "Hide" : "View"} {title}
      </button>
      {open && (
        <section id={id} className="ray-log-panel" aria-label={title}>
          {children}
        </section>
      )}
    </div>
  );
}

function LogOutput({ read, children }: { read: LogReader; children?: ReactNode }) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<LogResult>();
  useEffect(() => {
    const request = new AbortController();
    void read(request.signal).then(
      (text) => {
        if (!request.signal.aborted) {
          setResult({ read, revision, text: text.slice(-logDisplayLimit), clipped: text.length > logDisplayLimit });
        }
      },
      (error: unknown) => {
        if (!request.signal.aborted) {
          setResult({ read, revision, error: error instanceof Error ? error.message : "Logs unavailable" });
        }
      },
    );
    return () => request.abort();
  }, [read, revision]);

  const current = result?.read === read && result.revision === revision ? result : undefined;
  return (
    <>
      <div className="ray-log-toolbar">
        {children}
        <button type="button" disabled={!current} onClick={() => setRevision((n) => n + 1)}>
          Refresh logs
        </button>
      </div>
      {!current ? (
        <p role="status">Reading logs…</p>
      ) : "error" in current ? (
        <p role="alert">{current.error}</p>
      ) : current.text ? (
        <>
          {current.clipped && <p>Showing the end of the log.</p>}
          <pre aria-label="Log output" tabIndex={0}>
            {current.text}
          </pre>
        </>
      ) : (
        <p>No log output returned.</p>
      )}
    </>
  );
}

export function JobLogs({ proxy, submission }: { proxy: string; submission: string }) {
  const read = useCallback((signal: AbortSignal) => readJobLogs(proxy, submission, signal), [proxy, submission]);
  return (
    <LogDisclosure title="Ray job logs">
      <LogOutput read={read} />
    </LogDisclosure>
  );
}

function PodLogOutput({ pod, containers }: { pod: Pod; containers: string[] }) {
  const [container, setContainer] = useState(containers[0]);
  const [previous, setPrevious] = useState(false);
  const read = useCallback(
    (signal: AbortSignal) => readPodLogs(pod, container, previous, signal),
    [pod, container, previous],
  );
  return (
    <LogOutput read={read}>
      <label>
        Container
        <select value={container} onChange={(event) => setContainer(event.target.value)}>
          {containers.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <label>
        Instance
        <select
          value={previous ? "previous" : "current"}
          onChange={(event) => setPrevious(event.target.value === "previous")}
        >
          <option value="current">Current</option>
          <option value="previous">Previous</option>
        </select>
      </label>
      <p className="ray-log-limit">Up to {podLogLines} lines</p>
    </LogOutput>
  );
}

export function PodLogs({ pod, title }: { pod: Pod; title: string }) {
  const containers = pod.containers.flatMap(({ name }) => (name ? [name] : []));
  if (!containers.length) return null;
  return (
    <LogDisclosure title={title}>
      <PodLogOutput key={pod.uid} pod={pod} containers={containers} />
    </LogDisclosure>
  );
}
