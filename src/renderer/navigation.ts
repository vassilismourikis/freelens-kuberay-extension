export const rayViews = {
  clusters: { pageId: "ray", title: "RayClusters" },
  jobs: { pageId: "ray-jobs", title: "Jobs" },
  workers: { pageId: "ray-workers", title: "Workers" },
  nodes: { pageId: "ray-nodes", title: "Nodes" },
  actors: { pageId: "ray-actors", title: "Actors" },
  tasks: { pageId: "ray-tasks", title: "Tasks" },
  serve: { pageId: "ray-serve", title: "Serve replicas" },
} as const;

export type RayView = keyof typeof rayViews;
