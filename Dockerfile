FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
# Hugging Face Spaces runs the container as uid 1000 (the "node" user), so it must own the app
# directory: the data folder and the embedding-model cache are written at runtime.
RUN mkdir -p /app/data && chown -R node:node /app
USER node
ENV NODE_ENV=production PORT=7860
EXPOSE 7860
CMD ["node", "server/index.js"]
