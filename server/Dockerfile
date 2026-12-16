FROM node:22-alpine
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
