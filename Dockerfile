# The hosted Yada web app (landing page, app, agent API) on preprod.
# Builds the validators (blueprint), the off-chain library and the app, then
# serves them. Secrets come from the host's settings, never from this file.
# The full Node image already has curl, git and CA certificates.
FROM node:22

ARG AIKEN_VERSION=v1.1.24
ARG JUST_VERSION=1.40.0

RUN curl -sSfL "https://github.com/aiken-lang/aiken/releases/download/${AIKEN_VERSION}/aiken-x86_64-unknown-linux-musl.tar.gz" \
    | tar xz --strip-components=1 -C /usr/local/bin aiken-x86_64-unknown-linux-musl/aiken \
 && curl -sSfL "https://github.com/casey/just/releases/download/${JUST_VERSION}/just-${JUST_VERSION}-x86_64-unknown-linux-musl.tar.gz" \
    | tar xz -C /usr/local/bin just

WORKDIR /yada
COPY . .

# Blueprint, off-chain library, then the app's Next.js production build.
RUN just build-on-chain && just build-off-chain && just build-app

WORKDIR /yada/app
ENV NODE_ENV=production
EXPOSE 5173
ENV NEXT_TELEMETRY_DISABLED=1
# Render sets PORT; Next.js listens on it (5173 by default).
CMD ["npm", "start"]
