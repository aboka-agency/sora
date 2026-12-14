---
name: k8-spot-tolerant
description: Write platform-agnostic Kubernetes configurations that remain stable on spot / preemptible instances.
---

# Spot-Tolerant Kubernetes Configuration

Use whenever designing or reviewing Kubernetes workloads intended to run on interruptible cloud capacity (AWS Spot, GCP Preemptible, Azure Spot, etc.).

## Do NOT

- Do **NOT** hard-code provider-specific labels such as `node.kubernetes.io/instance-type`, `topology.kubernetes.io/region`, or AWS/GCP/Azure proprietary labels in your manifests.
- Do **NOT** run stateful workloads on spot-only capacity without replication and externalised storage.
- Do **NOT** use `hostPath`, `hostNetwork`, or `hostPID` on spot workloads.
- Do **NOT** set `maxUnavailable: 0` on a PodDisruptionBudget — spot nodes can and will be reclaimed, and blocking voluntary evictions makes graceful draining impossible.
- Do **NOT** use `:latest` image tags. Pin tags or digests.
- Do **NOT** assume nodes are permanent. Design for 30-second termination windows.

## Scope

- **Applies to**: designing and reviewing Kubernetes Deployments, StatefulSets, Jobs, and CronJobs intended for spot or preemptible instances.
- **Does NOT apply to**: managed services (Cloud SQL, GCS, etc.), local development clusters (k3d, kind), or non-Kubernetes infrastructure.

## When Blocked

- If the workload requires strict single-replica semantics (e.g., a legacy singleton), **stop** and call `record_issue`. Spot is the wrong node pool for such workloads.
- If the cloud provider's spot termination notice period is unknown, **do not guess**. Stop and report.
- If a requested storage class does not support zone-redundant reattachment, **stop** and flag the gap.

## 1. Core Assumption — Nodes Will Be Reclaimed

- Treat every spot node as temporary. Cloud providers give roughly 30 seconds to 2 minutes of notice, then the node is gone.
- Optimize for *fast recovery*, not for preventing interruption.
- Keep workloads stateless and horizontally scalable. Externalize databases, caches, sessions, queues, and object storage.
- Avoid one-replica singletons, databases, message brokers, or stateful coordinators on spot-only capacity unless they are themselves replicated.

## 2. Platform-Agnostic Spot Identification

- Do not hard-code provider labels like `node.kubernetes.io/instance-type`, `topology.kubernetes.io/region`, or cloud-proprietary labels.
- Standardize your own cluster labels for capacity type:
    - `capacity-type: spot`
    - `capacity-type: on-demand`
- Apply a taint to spot nodes so only spot-aware workloads schedule there:
    - `spot=true:NoSchedule`
- Use well-known topology labels only for spread and affinity:
    - `topology.kubernetes.io/zone`
    - `kubernetes.io/hostname`

## 3. Pod and Container Resilience Checklist

- **Replicas**: run at least `2` replicas for non-critical workloads and `3` across zones for production. Never run one replica if uptime matters.
- **Graceful shutdown**: handle `SIGTERM` in the application. Set `terminationGracePeriodSeconds` long enough for in-flight requests to finish.
- **preStop hook**: use a short `sleep 5` to `sleep 15` preStop hook only if the application needs extra time before receiving `SIGTERM`. Keep it short; do not use it to defer the inevitable.
- **Health probes**: define startup, readiness, and liveness probes. Make liveness conservative so a transient network blip during a node interruption does not cascade into extra restarts.
- **Resources**:
    - Set CPU requests equal to the steady-state need; set CPU limits only if noisy neighbors are a real concern.
    - Set memory request equal to memory limit. Do not overcommit memory on spot nodes.
    - If using `emptyDir`, set an `ephemeral-storage` request/limit.
- **No local state**:
    - Avoid `hostPath`, `hostNetwork`, `hostPID`.
    - Do not store valuable data in `emptyDir`; use external storage or managed services.
- **Image hygiene**: pin image tags or digests. Never use `latest`.
- **Security context**: run as non-root with a read-only root filesystem and dropped capabilities.

## 4. Topology and Scheduling

- **Topology spread constraint**: spread pods across zones first, then across hosts. Example weights:
    - `topologyKey: topology.kubernetes.io/zone` with `whenUnsatisfiable: DoNotSchedule` when replicas >= zones.
    - `topologyKey: kubernetes.io/hostname` with `whenUnsatisfiable: ScheduleAnyway`.
- **Pod anti-affinity**: add a soft `podAntiAffinity` rule so replicas prefer to land on different nodes, but do not make it required unless the cluster is large enough.
- **Tolerations**: tolerate the spot taint explicitly.
- **Node affinity**: prefer spot but allow fall-back to on-demand if spot capacity is unavailable.
- Do not require a specific node name, instance type, or zone unless the workload genuinely needs it.

## 5. Autoscaling and Disruption Budgets

- **HorizontalPodAutoscaler**: set `minReplicas: 2` at minimum. Scale up quickly when load increases, scale down slowly to avoid thrashing on spot churn.
- **PodDisruptionBudget**: allow voluntary disruptions during node drains. Use `minAvailable` or `maxUnavailable` as a percentage, never `maxUnavailable: 0`.
- **Cluster Autoscaler / Karpenter**:
    - Use a node pool or provisioner that mixes spot and on-demand.
    - Prefer spot with a higher weight, but allow on-demand fallback.
    - Do not let critical single-pod workloads depend entirely on spot availability.

## 6. Storage

- Avoid `local` PersistentVolumes and node-local storage on spot nodes.
- Use network-attached, replicated, or managed storage that survives node loss.
- If using StatefulSets, ensure PVCs can reattach to a replacement pod in the same zone quickly. Prefer operator-managed replicated data stores instead of a single stateful pod on spot.

## 7. Interruption Awareness

- Keep the workload itself provider-agnostic. The application should not know which cloud is reclaiming the node; it only needs to handle `SIGTERM`.
- If your cluster has a node termination handler, deploy it as a DaemonSet to speed up graceful draining when a spot reclaim notice arrives.
- For batch workloads, use Jobs or CronJobs with retry/backoff limits and idempotent tasks. Clean up finished pods to avoid clutter.

## 8. Observability

- Alert on:
    - `kube_pod_status_reason{reason="Evicted"}` spikes.
    - High pod restart rate.
    - Nodes `NotReady` longer than a few minutes.
    - Workload scheduling failures for spot-only workloads.
- Log shutdown initiation, drain progress, and remaining in-flight request count.
- Expose application-level readiness so load balancers stop routing traffic as soon as shutdown begins.

## 9. Validation and Testing

- Render manifests with `helm template` or `kustomize build` and validate with `kubeconform`.
- In staging, delete one pod and confirm traffic is unaffected.
- Drain a spot-labeled node and verify replicas reschedule within the PDB window.
- Run chaos experiments that randomly terminate pods/nodes to verify recovery and autoscaling.
- Benchmark startup time. On spot, fast startup equals faster recovery.

## 10. Example Platform-Agnostic Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
    name: worker
spec:
    replicas: 3
    strategy:
        type: RollingUpdate
        rollingUpdate:
            maxSurge: 25%
            maxUnavailable: 0
    selector:
        matchLabels:
            app: worker
    template:
        metadata:
            labels:
                app: worker
        spec:
            terminationGracePeriodSeconds: 60
            tolerations:
              - key: spot
                operator: Equal
                value: "true"
                effect: NoSchedule
            affinity:
                nodeAffinity:
                    preferredDuringSchedulingIgnoredDuringExecution:
                      - weight: 100
                        preference:
                            matchExpressions:
                              - key: capacity-type
                                operator: In
                                values:
                                  - spot
                      - weight: 50
                        preference:
                            matchExpressions:
                              - key: capacity-type
                                operator: In
                                values:
                                  - on-demand
                podAntiAffinity:
                    preferredDuringSchedulingIgnoredDuringExecution:
                      - weight: 100
                        podAffinityTerm:
                            labelSelector:
                                matchExpressions:
                                  - key: app
                                    operator: In
                                    values:
                                      - worker
                            topologyKey: kubernetes.io/hostname
            topologySpreadConstraints:
              - maxSkew: 1
                topologyKey: topology.kubernetes.io/zone
                whenUnsatisfiable: DoNotSchedule
                labelSelector:
                    matchLabels:
                        app: worker
              - maxSkew: 1
                topologyKey: kubernetes.io/hostname
                whenUnsatisfiable: ScheduleAnyway
                labelSelector:
                    matchLabels:
                        app: worker
            containers:
              - name: app
                image: registry.example.com/worker:v1.2.3
                ports:
                  - containerPort: 8080
                lifecycle:
                    preStop:
                        exec:
                            command:
                              - /bin/sh
                              - -c
                              - sleep 10
                resources:
                    requests:
                        cpu: 250m
                        memory: 512Mi
                    limits:
                        memory: 512Mi
                startupProbe:
                    httpGet:
                        path: /healthz
                        port: 8080
                    failureThreshold: 30
                    periodSeconds: 5
                readinessProbe:
                    httpGet:
                        path: /ready
                        port: 8080
                    initialDelaySeconds: 5
                    periodSeconds: 5
                livenessProbe:
                    httpGet:
                        path: /healthz
                        port: 8080
                    initialDelaySeconds: 10
                    periodSeconds: 15
                    failureThreshold: 3
                securityContext:
                    runAsNonRoot: true
                    readOnlyRootFilesystem: true
                    allowPrivilegeEscalation: false
                    capabilities:
                        drop:
                          - ALL
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
    name: worker
spec:
    minAvailable: 2
    selector:
        matchLabels:
            app: worker
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
    name: worker
spec:
    scaleTargetRef:
        apiVersion: apps/v1
        kind: Deployment
        name: worker
    minReplicas: 3
    maxReplicas: 20
    metrics:
      - type: Resource
        resource:
            name: cpu
            target:
                type: Utilization
                averageUtilization: 70
    behavior:
        scaleDown:
            stabilizationWindowSeconds: 300
```
