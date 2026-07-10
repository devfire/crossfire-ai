# Portable API image for App Runner / ECS (not Amplify Hosting).
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
COPY packages/contracts/package.json packages/contracts/
COPY services/api/package.json services/api/
RUN npm install --workspace=@crossfire/contracts --workspace=@crossfire/api

FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/packages/contracts/node_modules ./packages/contracts/node_modules
COPY --from=deps /app/services/api/node_modules ./services/api/node_modules
COPY package.json ./
COPY packages/contracts packages/contracts
COPY services/api services/api
RUN npm run build --workspace=@crossfire/contracts \
 && npm run build --workspace=@crossfire/api

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/contracts ./packages/contracts
COPY --from=build /app/services/api ./services/api
WORKDIR /app/services/api
EXPOSE 8080
CMD ["node", "dist/index.js"]
