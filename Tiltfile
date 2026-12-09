# -*- mode: Python -*-
# Tiltfile for catalyst-ui development workflow
#
# Usage:
#   tilt up                      # local k3d cluster (default)
#   tilt up -- --cluster=talos   # the Talos homelab cluster, when it is up
#   tilt down                    # tear down
#
# NOTE ON PORTS: Tilt's own UI defaults to 10350, and other catalyst projects in
# this workspace run their own Tilt. If 10350 is taken, start with
# `tilt up --port 10351` — the second session fails to bind otherwise.
#
# Prerequisites (local, the default):
#   - k3d cluster `catalyst-dev` running, with its `catalyst-dev-registry`
#     (k3d cluster list / k3d registry list)
#   - Docker running
#   - kubectl context k3d-catalyst-dev
#
# Prerequisites (talos):
#   - talos00 reachable and kubectl context admin@talos-default
#   - registry port-forward, see the talos branch below

config.define_string('cluster', args=False, usage='local (default) | talos')
cfg = config.parse()
CLUSTER = cfg.get('cluster', 'local')

# =============================================================================
# Cluster / registry configuration
# =============================================================================

# Both the homelab and the local sandbox are allowlisted. Tilt refuses to deploy
# to a context not named here, which is the guard that stops a stray `tilt up`
# from pushing a dev image at a production cluster.
allow_k8s_contexts([
    'admin@talos-default',
    'talos-default',
    'admin@catalyst-cluster',
    'k3d-catalyst-dev',
])

if CLUSTER == 'talos':
    # The homelab registry, reached through a port-forward you must run yourself:
    #   kubectl port-forward -n registry svc/nexus-docker 5000:5000
    # Careful on macOS: AirPlay Receiver (Control Center) also listens on 5000.
    # Turn it off in System Settings > General > AirDrop & Handoff, or the push
    # lands in AirPlay and Tilt reports an opaque registry error.
    default_registry('localhost:5000')
    K8S_DIR = 'k8s'
    print('Tilt target: TALOS homelab cluster (k8s/)')
else:
    # k3d publishes catalyst-dev-registry on host port 5005. Inside the cluster
    # the same registry answers to k3d-catalyst-dev-registry:5000, so the image
    # reference has to be rewritten on the way in — that is what
    # host_from_cluster does. Without it the kubelet tries to pull localhost:5005
    # from inside the node, where nothing is listening.
    default_registry(
        'localhost:5005',
        host_from_cluster='k3d-catalyst-dev-registry:5000',
    )
    K8S_DIR = 'k8s-dev'
    print('Tilt target: LOCAL k3d cluster catalyst-dev (k8s-dev/)')

# =============================================================================
# Build
# =============================================================================

# The bundle is built on the HOST, not inside the image.
#
# The production Dockerfile runs yarn install + yarn build:app in a
# node:24-alpine stage and copies the result into nginx:alpine. Correct for a
# release, wrong for an inner loop: the final image has no /app and no yarn, so
# the live_update this Tiltfile used to declare — sync('./app', '/app/app') then
# `cd /app && yarn build:app` — could never have applied. It was syncing into a
# directory that does not exist in the image and shelling out to a binary that
# is not installed, so every edit silently degraded to a full image rebuild.
#
# Building host-side instead means an edit costs one `vite build` (~15s) and a
# file sync, with no Docker work at all.
local_resource(
    'app-bundle',
    cmd='yarn build:app',
    deps=[
        './app',
        './lib',
        './public',
        './vite.app.config.ts',
        './tsconfig.json',
        './package.json',
    ],
    labels=['build'],
)

docker_build(
    'catalyst-ui-dev',
    '.',
    dockerfile='Dockerfile.tilt',
    # Keep the build context to what Dockerfile.tilt actually copies. Without
    # this the whole repo (docs/api-html alone is ~1700 files) is tarred up and
    # shipped to the daemon on every rebuild.
    only=['dist/app', 'docker'],
    live_update=[
        # nginx serves straight off disk, so a synced file is live on the next
        # request — no reload, no restart.
        sync('./dist/app', '/usr/share/nginx/html'),
        # sync() preserves host file modes, and `yarn build:app` emits config.js
        # and health.json at 600 while everything else is 644. nginx's workers
        # run as uid 101, so those arrive unreadable and nginx returns 403.
        # health.json is the liveness/readiness probe target, so without this the
        # pod is killed on a permissions error a few seconds after every sync.
        run('chmod -R a+rX /usr/share/nginx/html'),
    ],
)

# =============================================================================
# Kubernetes
# =============================================================================

k8s_yaml(kustomize(K8S_DIR))

k8s_resource(
    'catalyst-ui',
    port_forwards=[
        port_forward(3000, 80, name='app'),
    ],
    labels=['app'],
    resource_deps=['app-bundle'],
)

# =============================================================================
# devx: the rest of the workflow, in the same pane as the deploy
# =============================================================================
#
# Procfile.dev (via `yarn dev` + foreman) runs build-watch, storybook and the
# app side by side. Tilt covers the app; these resources bring the others in so
# one dashboard shows the whole loop instead of Tilt in one terminal and foreman
# in another. Storybook is auto-started; the gates are manual — they are for
# when you want them, not on every keystroke.

local_resource(
    'storybook',
    serve_cmd='yarn dev:storybook',
    links=[link('http://localhost:6006', 'Storybook')],
    labels=['devx'],
)

local_resource(
    'test',
    cmd='yarn test',
    auto_init=False,
    trigger_mode=TRIGGER_MODE_MANUAL,
    labels=['gates'],
)

local_resource(
    'lint',
    cmd='yarn lint',
    auto_init=False,
    trigger_mode=TRIGGER_MODE_MANUAL,
    labels=['gates'],
)

local_resource(
    'typecheck',
    cmd='tsc -p tsconfig-build.json --noEmit',
    auto_init=False,
    trigger_mode=TRIGGER_MODE_MANUAL,
    labels=['gates'],
)

local_resource(
    'build-lib',
    cmd='yarn build',
    auto_init=False,
    trigger_mode=TRIGGER_MODE_MANUAL,
    labels=['gates'],
)

local_resource(
    'docs-api',
    cmd='yarn docs:api',
    auto_init=False,
    trigger_mode=TRIGGER_MODE_MANUAL,
    labels=['devx'],
)

print("""
=============================================================================
  catalyst-ui dev environment
=============================================================================

  app         http://localhost:3000   (port-forward -> pod :80)
  storybook   http://localhost:6006

  Edit anything under app/ lib/ public/ and the app-bundle resource rebuilds,
  then Tilt syncs dist/app into the running pod. No image rebuild.

  Manual gates (trigger from the Tilt UI): test, lint, typecheck, build-lib
  Also manual: docs-api (regenerates docs/api-html)

  Targeting another cluster:  tilt up -- --cluster=talos
=============================================================================
""")
