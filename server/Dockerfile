# PyMoney server image: the core, the stores and the HTTP API.
#
# Built from this directory (the `server/` component), which is all it needs:
#   docker build --target runtime -t pymoney:runtime server/
#   docker build --target test server/ && docker run --rm <image>
# The web frontend has its own image (../frontend/Dockerfile); the desktop is
# not a container at all.
#
# Targets:
#   runtime  the installed package, no build tools, non-root  (default)
#   test     runtime plus dev dependencies and the test suite
#
# Pinned to a minor version of the base image; Dependabot bumps it. Pin to a
# digest instead once there is something to deploy for real.
ARG PYTHON_VERSION=3.12

# --------------------------------------------------------------------------
# builder: produce a wheel, so the runtime image never sees a compiler
# --------------------------------------------------------------------------
FROM python:${PYTHON_VERSION}-slim AS builder

ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /build

RUN pip install --no-cache-dir build==1.2.2.post1

# Source layout only; see .dockerignore for what is deliberately excluded.
COPY pyproject.toml README.md ./
COPY src ./src

RUN python -m build --wheel --outdir /dist

# --------------------------------------------------------------------------
# runtime: what would actually be deployed
# --------------------------------------------------------------------------
FROM python:${PYTHON_VERSION}-slim AS runtime

ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# Unprivileged from the start: a container that never needs root should never
# have it, and retrofitting this once volumes exist is painful.
RUN groupadd --system --gid 1001 pymoney \
    && useradd --system --uid 1001 --gid pymoney --create-home pymoney

COPY --from=builder /dist/*.whl /tmp/
# The `api`, `store` and `postgres` extras: the domain core needs nothing, but an
# image that cannot serve or reach a database is not worth deploying.
RUN pip install --no-cache-dir "$(echo /tmp/*.whl)[api,store,postgres]" \
    && rm -f /tmp/*.whl

# Attachment blobs live here. The directory is created and handed to the
# unprivileged user now, so a volume mounted over it at run time inherits the
# right ownership -- the process writes per-book subdirectories under it, and
# the rest of the image filesystem stays read-only.
RUN mkdir -p /var/lib/pymoney/attachments \
    && chown -R pymoney:pymoney /var/lib/pymoney
ENV PYMONEY_ATTACHMENTS_DIR=/var/lib/pymoney/attachments
VOLUME ["/var/lib/pymoney/attachments"]

USER pymoney
WORKDIR /home/pymoney

EXPOSE 8000

# The component inventory, not the server: it exits, so it doubles as the
# image's smoke test (a broken wheel or a missing extra shows up here). Compose
# overrides it with uvicorn for the api service. Migrations run from the same
# image with `python -m pymoney.store.migrate`; there is no alembic.ini here and
# none is needed.
CMD ["python", "-m", "pymoney"]

# --------------------------------------------------------------------------
# test: the same wheel, plus the suite that proves it works
# --------------------------------------------------------------------------
FROM runtime AS test

USER root
# Installed from the source tree rather than the wheel so that tests/ and the
# tool configuration in pyproject.toml are both present.  alembic.ini is needed
# too: the migration tests build their Config from it relative to the working
# directory, and alembic silently treats a missing ini as an empty config
# ("No 'script_location' key found in configuration").
COPY pyproject.toml README.md alembic.ini ./
COPY src ./src
COPY tests ./tests
COPY scripts ./scripts
# The shipped API contract; tests/test_api_sync.py checks the code still
# matches it.
COPY docs/openapi.json ./docs/openapi.json
# This image holds the server alone: no Qt, no frontend. The desktop client
# is its own package (../desktop) with its own suite and its own coverage
# gate, so nothing here is skipped and the gate below measures what the image
# actually ships.
#
# --upgrade-strategy eager: this RUN can land on top of a cached runtime layer
# whose dependency versions are days old, and a plain `pip install` keeps any
# dependency that already satisfies its bound. The suite would then generate
# the OpenAPI document from older libraries than CI's runner jobs resolve --
# and tests/test_api_sync.py's drift test would fail on versions, not on code.
# Eager upgrading re-resolves the whole tree as a fresh install would, on
# every build that reaches this layer.
RUN pip install --no-cache-dir --upgrade --upgrade-strategy eager -e '.[dev]' \
    && chown -R pymoney:pymoney /home/pymoney

USER pymoney
ENV HYPOTHESIS_STORAGE_DIRECTORY=/tmp/hypothesis
CMD ["pytest", "--hypothesis-profile=ci", "--cov=src/pymoney", "--cov-report=term-missing"]
