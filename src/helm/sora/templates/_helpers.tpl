{{/*
Sora Platform — Helper Templates
*/}}

{{/*
Common labels applied to every resource.
*/}}
{{- define "sora.labels" -}}
app.kubernetes.io/name: sora
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ include "sora.chart" . }}
{{- if .Values.global.labels }}
{{- toYaml .Values.global.labels }}
{{- end }}
{{- end }}

{{/*
Selector labels used by Services and Deployments.
*/}}
{{- define "sora.selectorLabels" -}}
app.kubernetes.io/name: sora
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/*
Chart name and version (used in the chart label above).
*/}}
{{- define "sora.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Full image reference for a component.
Usage: {{ include "sora.image" (dict "root" . "component" .Values.coreBackend) }}
*/}}
{{- define "sora.image" -}}
{{- $registry := .root.Values.global.imageRegistry -}}
{{- $repo := .component.image.repository -}}
{{- $tag := .component.image.tag | toString -}}
{{- if $registry -}}
{{- printf "%s/%s:%s" $registry $repo $tag -}}
{{- else -}}
{{- printf "%s:%s" $repo $tag -}}
{{- end -}}
{{- end }}

{{/*
Image pull policy for a component (falls back to global).
*/}}
{{- define "sora.imagePullPolicy" -}}
{{- if .component.image.pullPolicy -}}
{{- .component.image.pullPolicy -}}
{{- else -}}
{{- .root.Values.global.imagePullPolicy -}}
{{- end -}}
{{- end }}

{{/*
Spot node toleration. Included when component.spot.enabled is true.
*/}}
{{- define "sora.spotTolerations" -}}
tolerations:
  - key: spot
    operator: Equal
    value: "true"
    effect: NoSchedule
{{- end }}

{{/*
Spot node affinity (prefer spot, fallback to on-demand).
*/}}
{{- define "sora.spotAffinity" -}}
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
              - key: app.kubernetes.io/component
                operator: In
                values:
                  - {{ .componentName }}
          topologyKey: kubernetes.io/hostname
{{- end }}

{{/*
Standard (non-spot) node affinity — prefer on-demand nodes.
*/}}
{{- define "sora.standardAffinity" -}}
affinity:
  nodeAffinity:
    preferredDuringSchedulingIgnoredDuringExecution:
      - weight: 100
        preference:
          matchExpressions:
            - key: capacity-type
              operator: In
              values:
                - on-demand
{{- end }}

{{/*
Generate DATABASE_URL from Postgres values.
*/}}
{{- define "sora.databaseUrl" -}}
{{- $pg := .Values.postgres -}}
{{- printf "postgresql://%s:$(POSTGRES_PASSWORD)@%s:%d/%s" $pg.user "sora-postgres" (int $pg.port) $pg.database -}}
{{- end }}
