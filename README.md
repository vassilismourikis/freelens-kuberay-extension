# KubeRay for Freelens

Inspect Ray jobs, GPU worker activity, scheduling events, and logs from the **Ray** section of the Freelens cluster sidebar. The extension is built for Freelens 2.1.x and uses your existing Kubernetes credentials for read-only access.

[Download the latest release](https://github.com/vmourikis/freelens-kuberay-extension/releases/latest) · [Install or update](#install-or-update) · [Troubleshooting](#troubleshooting) · [Kubernetes permissions](#minimum-kubernetes-rbac)

![Freelens desktop with the Ray sidebar expanded and the RayClusters overview showing worker readiness, job counts, and cluster configuration](docs/images/rayclusters.png)

*Screenshots captured in the Freelens 2.1.0 desktop app with the released extension installed and connected to a local demo API serving synthetic workload data.*

## Install or update

1. Download the installable `.tgz` and its matching `.tgz.sha256` from **Assets** on the latest release. Save both in the same directory. [Latest release](https://github.com/vmourikis/freelens-kuberay-extension/releases/latest)
2. In Freelens, open **Extensions** with **Ctrl+Shift+E** or **Cmd+Shift+E** on macOS. Enter the absolute path to the `.tgz` file and choose **Install**. Installing the new tarball replaces an existing installation of the extension. [Freelens installation behavior](https://github.com/freelensapp/freelens/blob/v2.1.0/docs/extensions/api.md#delivery)
3. Open your Kubernetes cluster, expand **Ray** in the left sidebar, and select **RayClusters**. Choose a RayCluster in the dropdown. If you have namespace-scoped access, enter its namespace and choose **Apply**.

Dashboard data requires access to the selected RayCluster's head Service proxy. Kubernetes pod and scheduling evidence can still be available when that proxy is unavailable. See the [permissions table](#minimum-kubernetes-rbac) for each view.

## What you can inspect

| View | What it shows |
| --- | --- |
| **RayClusters** | Cluster configuration, Ray version, worker groups, and observed job and activity counts. |
| **Jobs** | Search and filter jobs. Expand a row for failure timing, matched driver pod, container terminations, and logs. |
| **Workers** | Pending pod scheduler messages, Kubernetes GPU requests, measured GPU utilization where reported, and Ray workloads observed on each worker. |
| **Nodes** | Ray node states, addresses, IDs, and lifecycle times. |
| **Actors** and **Tasks** | Search the live actor rows and running task rows returned by Ray. |
| **Serve replicas** | Search replicas by application, deployment, actor, node, or state. |

The selected RayCluster carries across views in the same Freelens cluster window. Use **Refresh** to collect a fresh snapshot.

## Investigate a failed job

1. Open **Ray → Jobs**, set **Status** to **FAILED**, and expand a job row.
2. Compare the **Failure time** with the driver's container termination time, reason, exit code, and memory limit. The current and previous container instances are listed separately.
3. Select the driver pod name to open the native Freelens pod drawer, or choose **View Ray job logs** to read submission output inline.

![Expanded failed Ray job showing its failure time, matched driver pod, job log output, and a previous OOMKilled container](docs/images/job-evidence.png)

## Investigate a pending GPU worker

Open **Ray → Workers** and read the **Scheduling evidence** on the pending worker. Compare the scheduler's message with the **Kubernetes GPU requests** on running workers. Their cards show logical Ray resource usage, measured GPU utilization where available, and observed drivers, actors, tasks, and Serve replicas.

![Workers view showing a pending worker's FailedScheduling event and requested GPU resources](docs/images/worker-scheduling.png)

## View logs

- Expand a submitted job and choose **View Ray job logs** to read its Ray Jobs API output. **View driver pod logs** appears when the extension identifies the driver pod.
- Choose **View worker pod logs** on a worker card or **View head pod logs** in the cluster configuration. Select the container and **Current** or **Previous** instance. Pod log requests are limited to 200 lines and 256 KiB.
- **Refresh logs** takes another snapshot. Closing the log view cancels any current read.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| **Ray** is missing from the sidebar | Open the Extensions screen and check that KubeRay is installed and enabled. Then open a Kubernetes cluster in Freelens. |
| **No RayClusters visible in this scope** | Enter the namespace where KubeRay created the RayCluster and choose **Apply**. Check `list` access to `rayclusters.ray.io` there. |
| **Head Service unavailable**, **Access denied**, or missing Ray rows | Check that the selected RayCluster has a head Service exposing its dashboard port. Confirm `list` access to `services` and `get` access to `services/proxy`. The Ray dashboard can apply its own authentication. |
| **Access denied** when opening pod logs | Check `get` access to both `pods` and `pods/log` in the pod's namespace. Choose **Previous** to read output from a prior container instance if Kubernetes still retains it. |
| **Ray tasks** shows dropped task-status events | The event count describes missing telemetry. Use the rows Ray returned and other workload evidence when assessing worker activity. |

## Minimum Kubernetes RBAC

Grant the individual permissions needed in each inspected namespace. A namespaced Role and RoleBinding suffice when the operator supplies the namespace.

| Feature | API group | Resource | Verb |
| --- | --- | --- | --- |
| Discover RayClusters, specs and worker groups | `ray.io` | `rayclusters` | `list` |
| Observe readiness, worker requests, container status and correlate driver pods | core | `pods` | `list` |
| Recheck pod UID for logs and the native drawer | core | `pods` | `get` |
| Include associated KubeRay submissions and deployment status | `ray.io` | `rayjobs` | `list` |
| Discover the dashboard Service and its exposed port | core | `services` | `list` |
| Read Ray jobs, job output, nodes, actors, tasks, Serve, autoscaler and metrics | core | `services/proxy` | `get` |
| Read container logs | core | `pods/log` | `get` |
| Read retained scheduler evidence | core | `events` | `list` |

An all-namespaces RayCluster list requires cluster-wide list permission for that resource. After a denial the inspector tries namespaces already known to Freelens. A typed namespace works without permission to list namespaces or CRD definitions. The host manages permissions for any additional tabs opened in its native drawer.

Use the same Kubernetes context and identity as Freelens. Replace `ray-workloads` with the namespace you want to inspect. [Kubernetes authorization checks](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_auth/kubectl_auth_can-i/)

```sh
kubectl auth can-i list rayclusters.ray.io -n ray-workloads
kubectl auth can-i get services --subresource=proxy -n ray-workloads
kubectl auth can-i get pods --subresource=log -n ray-workloads
```

## Evidence and limits

- **Driver location.** The Jobs API supplies entrypoint node ID, driver process address, PID and timing when available. A KubeRay submission joins by namespace, selected cluster and submission ID. Each pod must have the selected cluster’s labels and a compatible owner UID when present. A Ray node ID joins to its recorded node incarnation. KubeRay’s pod-name-backed cloud instance ID is preferred when available. The IP fallback checks pod and node or job lifetimes, uniqueness and conflicting addresses. The extension displays **driver pod unknown** when it cannot establish identity. Task placement and the RayJob submitter never supply driver location.
- **Container memory.** The drawer button checks the pod UID with a fresh GET. Kubernetes records current and previous termination independently for each container. KubeRay uses the first template container for Ray. A sidecar OOM, a high object-store sample, or an exit code alone cannot establish that the driver was OOM-killed. The inspector displays Kubernetes reasons verbatim and labels object-store occupancy with its own sample time. Kubernetes retains limited termination history.
- **GPU scheduling.** Events join by pod UID. An expired event yields an explicit gap. Kubernetes GPU requests include named extended GPU and MIG resources, init-container requests, overhead and GPU limits that default to requests. The display itemizes container requests. The scheduler accounts for init containers separately. Ray logical resource usage, actor requirements and device utilization each have their own label. A CPU-only actor can keep a worker busy at zero logical GPU usage.
- **Idle scale-down.** The version hint prefers the dashboard runtime version and labels a fallback to the RayCluster spec. It classifies only the exact tags checked. Per-node idle time appears only if the autoscaler report supplies it. Two timestamped readings for the same pod UID and Ray node ID can show a decrease. This is a symptom that also occurs after real work. Many dashboards omit the timer. Missing actors, unknown placement and unavailable telemetry never count as proof of idleness.
- **Collection.** Reads run on page opening, selection and refresh. There is no recurring background poll. Changing RayClusters, hiding the page or unmounting cancels outstanding reads. Each GET has a 12-second deadline and an 8 MiB streamed body limit. Kubernetes lists use up to five 200-item pages. Namespace discovery after a denial checks up to 32 known namespaces. State queries request at most 1,000 records, flag partial responses and filter actors to ALIVE and tasks to RUNNING. All displayed times are UTC. Data stays in page memory. The extension does not log requests, credentials or job payloads.
- **Access gaps.** Kubernetes results remain visible when the dashboard is absent, its own authentication denies access, or the user's service-proxy permission is denied. Each source reports its own failure. RayCluster discovery tries v1 and falls back to v1alpha1 on a missing v1 endpoint. An ambiguous head Service or dashboard port leaves Ray data unavailable.

## Upstream contracts

The implementation starts from Freelens example tag **v2.1.0**, commit `89fe34a`. It uses the 2.1.0 SDK, separate TypeScript main and renderer programs, the example’s host-module Vite plugin, ES modules and pnpm packaging. The manifest declares `^2.1.0` using the host’s enforced major/minor compatibility syntax. The validation target is Freelens 2.1.x. [Tagged example](https://github.com/freelensapp/freelens-example-extension/tree/v2.1.0) · [Freelens compatibility contract](https://github.com/freelensapp/freelens/blob/v2.1.0/docs/extensions/api.md#c14-versioning-and-compatibility)

KubeRay discovery uses the cluster status, observed RayJob cluster/submission fields, the head Service selector and its named Kubernetes Service port. The Ray inspector sends GET requests through the cluster frame’s same-origin Kubernetes proxy. [KubeRay cluster schema](https://github.com/ray-project/kuberay/blob/v1.4.2/ray-operator/apis/ray/v1/raycluster_types.go) · [RayJob schema](https://github.com/ray-project/kuberay/blob/v1.4.2/ray-operator/apis/ray/v1/rayjob_types.go) · [KubeRay pod identity](https://github.com/ray-project/kuberay/blob/v1.4.2/ray-operator/controllers/ray/common/pod.go) · [Freelens renderer transport](https://github.com/freelensapp/freelens/blob/v2.1.0/packages/core/src/renderer/k8s/api-kube.injectable.ts)

Dashboard contracts were checked in Ray tags **2.53.0, 2.54.0, 2.54.1 and 2.55.0**. Additional versions can supply compatible responses. Incompatible or missing endpoints leave their fields unknown.

| Dashboard GET | Wire evidence used |
| --- | --- |
| `/api/version`, `/api/jobs/` | Version object and an unwrapped array of DRIVER and SUBMISSION job details. Job and submission IDs are distinct. [Jobs handlers](https://github.com/ray-project/ray/blob/ray-2.53.0/python/ray/dashboard/modules/job/job_head.py) · [JobDetails](https://github.com/ray-project/ray/blob/ray-2.53.0/python/ray/dashboard/modules/job/pydantic_models.py) |
| `/api/v0/nodes`, `/api/v0/actors`, `/api/v0/tasks` | Successful envelope with snake_case rows in `data.result.result`, truncation counters and partial-failure warnings. [State routes](https://github.com/ray-project/ray/blob/ray-2.55.0/python/ray/dashboard/modules/state/state_head.py) · [State schemas](https://github.com/ray-project/ray/blob/ray-2.55.0/python/ray/util/state/common.py) |
| `/nodes?view=summary` | Camel-case `data.summary` and `data.nodeLogicalResources`. Raylet store statistics and reporter GPU samples are optional. [Node handler](https://github.com/ray-project/ray/blob/ray-2.54.0/python/ray/dashboard/modules/node/node_head.py) · [Store metrics](https://github.com/ray-project/ray/blob/ray-2.54.0/python/ray/dashboard/modules/node/datacenter.py) |
| `/api/serve/applications/` | Applications → deployments → replicas with actor and node IDs. [Serve handler](https://github.com/ray-project/ray/blob/ray-2.53.0/python/ray/dashboard/modules/serve/serve_head.py) · [Replica schema](https://github.com/ray-project/ray/blob/ray-2.53.0/python/ray/serve/schema.py) |
| `/api/cluster_status` | Optional structured `data.clusterStatus.loadMetricsReport.idleTimeMap`. An IP-keyed reading also requires a report timestamp inside the matched node and pod lifetime. [Reporter handler](https://github.com/ray-project/ray/blob/ray-2.53.0/python/ray/dashboard/modules/reporter/reporter_head.py) · [Autoscaler report schema](https://github.com/ray-project/ray/blob/ray-2.53.0/python/ray/autoscaler/_private/util.py) |

The upstream reporter reproduced #60546 on **2.53.0** with autoscaler v2 and reproduced it again after the first fix, #60581. **2.54.0 and 2.54.1** contain that first change and lack the later already-idle guard. The reporter confirmed the follow-up, #60920. **2.55.0** contains that guard. The UI makes no inference about a cluster incident from the version alone. [Issue and reporter follow-up](https://github.com/ray-project/ray/issues/60546) · [2.54.0 release](https://github.com/ray-project/ray/releases/tag/ray-2.54.0) · [2.54.1 implementation](https://github.com/ray-project/ray/blob/ray-2.54.1/src/ray/raylet/scheduling/local_resource_manager.cc) · [Follow-up fix](https://github.com/ray-project/ray/pull/60920) · [2.55.0 implementation](https://github.com/ray-project/ray/blob/ray-2.55.0/src/ray/raylet/scheduling/local_resource_manager.cc)

## Build and verification

Use Node 24 and the pnpm version pinned in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm type:check
pnpm test
pnpm package
sha256sum -c freelens-kuberay-extension-0.1.0.tgz.sha256
tar -tzf freelens-kuberay-extension-0.1.0.tgz
```

The synthetic tests exercise the rendered failed-job workflow through the native drawer API call, a retained OOMKilled record, reused pod IP and name, CPU-only actor, direct driver, Serve replica, scheduler event, measured zero device utilization, and denied dashboard access. Tests also cover scoped RBAC, missing CRDs, incomplete State replies, idle readings, payload limits and cancellation. Build verification includes inspection of both packaged entry points. The desktop smoke check exercised the native sidebar and both current and previous pod log requests against the local demo API.
