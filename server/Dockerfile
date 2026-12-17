FROM node:22.24.0-alpine3.25
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY migrations ./migrations
RUN mkdir -p /app/uploads && chown -R node:node /app/uploads
ENV NODE_ENV=production
EXPOSE 3000
USER node
CMD ["npm","start"]
