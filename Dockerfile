FROM node:24-alpine
WORKDIR /app/relay
COPY relay/package.json ./
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund
COPY relay/index.js relay/protocol.js ./
COPY LICENSE NOTICE /app/
USER node
EXPOSE 18731/tcp
ENTRYPOINT ["node", "/app/relay/index.js"]
