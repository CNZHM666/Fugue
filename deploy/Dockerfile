FROM node:22-bookworm
WORKDIR /opt/fugue
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.mjs ./
COPY lib ./lib
COPY web ./web
COPY desktop/fugue.ico ./desktop/fugue.ico
USER node
CMD ["node","server.mjs","/project"]
