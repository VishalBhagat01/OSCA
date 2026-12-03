FROM node:20-alpine

RUN adduser -D -s /bin/sh sandbox \
    && mkdir -p /workspace \
    && chown -R sandbox:sandbox /workspace

USER sandbox
WORKDIR /workspace
