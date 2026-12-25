FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && mkdir /storage && chown node:node /storage
COPY . .
ENV PORT=3000 DB=/storage/twiggy.sqlite
USER node
EXPOSE 3000
CMD ["node","server.js"]
