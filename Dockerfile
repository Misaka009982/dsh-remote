FROM node:24-alpine
WORKDIR /app/relay
COPY relay/package.json ./
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund && mkdir /data && chown node:node /data
COPY relay/index.js relay/protocol.js relay/pair.js ./
COPY LICENSE NOTICE /app/
WORKDIR /data
ENV RELAY_DATA_DIR=/data
USER node
EXPOSE 18731/tcp
ENTRYPOINT ["node", "/app/relay/index.js"]
