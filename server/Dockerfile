# שרת מטבח החסד - קונטיינר ייצור
FROM node:22-alpine
ENV NODE_ENV=production TZ=Asia/Jerusalem
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
USER node
EXPOSE 3005
HEALTHCHECK --interval=60s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3005/api/health >/dev/null || exit 1
CMD ["node", "src/index.js"]
