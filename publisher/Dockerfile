# The `site-publisher` Cloud Run job (ADR 0001, decision 4; issue #36).
#
# The image is a packaging of this repository, nothing more: the logic it
# runs is `scripts/publish-site.cjs`, which lives in the repo precisely so
# `npm test` covers it. Nothing here is client-specific — one image per
# client project, built from the same tree, configured entirely by the
# per-client environment `deploy-client.yml` sets on the job.
#
# Built and pushed by deploy-client.yml's `publisher` job into Artifact
# Registry IN THE CLIENT'S OWN PROJECT. A single shared operator registry
# would mean every client project holds a read grant on an image path
# shared with every other client, and the Cloud Run job would pull across a
# project boundary — §8.4 is explicit that the job runs "under the project's
# own service account" with no cross-project credentials, and the image is
# part of that boundary.
#
# Build context is the repository root:
#   docker build -f publisher/Dockerfile -t <image> .
#
# `functions/vendor/shared.tgz` must exist in the context before the build
# (npm run prepare:functions) — functions/package.json depends on it by
# path, so `npm ci` cannot resolve the workspace tree without it.

FROM mirror.gcr.io/library/node:22.23.5-slim

# vite and firebase-tools are devDependencies of the workspace root: the
# job BUILDS the site, so a production-only install has nothing to build
# with.
ENV NODE_ENV=development \
    CI=true \
    # Vite's default heap is fine, but a large schedule plus source maps
    # has run a 512Mi task out of memory before it runs out of time.
    NODE_OPTIONS=--max-old-space-size=1536

# The job writes inside the image: the vite build emits apps/web/dist,
# `firebase target:apply` writes .firebaserc, and publish-site.cjs patches
# firebase.json's hosting rewrite region for this client. All of it is
# discarded when the execution ends. The files get their owner as they are
# written: a chown at the end stores each of them in a second layer.
RUN install -d -o node -g node /app
WORKDIR /app
USER node

# Manifests first, so a content change in the repo does not invalidate the
# install layer.
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node apps/web/package.json apps/web/package.json
COPY --chown=node:node functions/package.json functions/package.json
COPY --chown=node:node packages/shared/package.json packages/shared/package.json
COPY --chown=node:node functions/vendor/shared.tgz functions/vendor/shared.tgz
# The download cache would add 168 MB to the layer.
RUN npm ci --cache /tmp/npm-cache && rm -r /tmp/npm-cache

COPY --chown=node:node . .

# Keep the source commit with the image for later CMS-triggered builds.
ARG EVENT_BUILD_COMMIT
ENV EVENT_BUILD_COMMIT=${EVENT_BUILD_COMMIT}

ENTRYPOINT ["node", "scripts/publish-site.cjs"]
