# For Fly.io / Railway / any container host. No dependencies, so no install step.
FROM node:22-alpine
WORKDIR /app
COPY . .
ENV PORT=3000
EXPOSE 3000
CMD ["node", "src/server.js"]
