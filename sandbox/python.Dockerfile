FROM python:3.11-slim

RUN pip install --no-cache-dir pytest==8.3.4 \
    && useradd --create-home --shell /bin/sh sandbox \
    && mkdir -p /workspace \
    && chown -R sandbox:sandbox /workspace

USER sandbox
WORKDIR /workspace
