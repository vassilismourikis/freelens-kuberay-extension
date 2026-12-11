# freelens-kuberay-extension

A read-only Ray inspector for Freelens 2.1.x. Select a RayCluster to see its jobs, the pods hosting their drivers, and the workloads on its GPU workers. All reads use the active cluster frame and its existing Kubernetes credentials. The extension requires no in-cluster installation.

## Install and inspect a failed job

1. Keep `freelens-kuberay-extension-0.1.0.tgz` and `freelens-kuberay-extension-0.1.0.tgz.sha256` in the same directory.
2. Open **Extensions** in Freelens with **Ctrl+Shift+E** or **Cmd+Shift+E**. Enter the absolute path to the tarball and choose **Install**. Enable the extension if disabled.
3. Open a Kubernetes cluster and expand **Ray** in the Freelens sidebar. Choose **RayClusters** and select a RayCluster. If discovery is limited by RBAC, enter an accessible namespace and choose **Apply**.
4. Choose **Jobs**, set **Status** to **FAILED**, and expand a job. Compare the Ray failure time with the termination time, reason, exit code and memory limit for each container. Select the driver pod name to open its native Freelens detail drawer.
5. In **Workers**, compare a Pending pod’s scheduler message with running pods requesting GPUs. The worker cards show observed workloads and expand to show container, node and autoscaler details. **Refresh** takes another snapshot.
6. Use **Nodes**, **Actors**, **Tasks**, and **Serve replicas** to search the dashboard rows for the selected RayCluster. The **Actors** view requests live actors and the **Tasks** view requests running tasks.

## View logs

- Expand a submitted job and choose **View Ray job logs** to read its Ray Jobs API output. **View driver pod logs** appears when the extension identifies the driver pod.
- Choose **View worker pod logs** on a worker card or **View head pod logs** in the cluster configuration. Select the container and **Current** or **Previous** instance. Pod log requests are limited to 200 lines and 256 KiB.
- **Refresh logs** takes another snapshot. Closing the log view cancels any current read.

## Minimum Kubernetes RBAC

Grant the individual permissions needed in each inspected namespace. A namespaced Role and RoleBinding suffice when the operator supplies the namespace.

| Feature | API group | Resource | Verb |
| --- | --- | --- | --- |
| Discover RayClusters, specs and worker groups | `ray.io` | `rayclusters` | `list` |
| Observe readiness, worker requests, container status and correlate driver pods | core | `pods` | `list` |
| Recheck pod UID and open its native drawer | core | `pods` | `get` |
| Include associated KubeRay submissions and deployment status | `ray.io` | `rayjobs` | `list` |
| Discover the dashboard Service and its exposed port | core | `services` | `list` |
| Read Ray jobs, job output, nodes, actors, tasks, Serve, autoscaler and metrics | core | `services/proxy` | `get` |
| Read container logs | core | `pods/log` | `get` |
| Read retained scheduler evidence | core | `events` | `list` |

An all-namespaces RayCluster list requires cluster-wide list permission for that resource. After a denial the inspector tries namespaces already known to Freelens. A typed namespace works without permission to list namespaces or CRD definitions. The host manages permissions for any additional tabs opened in its native drawer.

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

The anonymized tests exercise the rendered failed-job workflow through the native drawer API call, a retained OOMKilled record, reused pod IP and name, CPU-only actor, direct driver, Serve replica, scheduler event, measured zero device utilization, and denied dashboard access. Tests also cover scoped RBAC, missing CRDs, incomplete State replies, idle readings, payload limits and cancellation. Build verification includes inspection of both packaged entry points. Live Freelens installation and live Kubernetes behavior have not been verified in this workspace.
