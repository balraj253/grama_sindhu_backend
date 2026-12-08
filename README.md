# grama_sindhu_backend

REST API for Grama Sindhu, built with **Node.js + Express 5 + TypeScript**.

## Requirements

- Node.js 22.9+ (uses `--env-file-if-exists`)

## Getting started

```bash
npm install
cp .env.example .env   # adjust values as needed
npm run dev            # http://localhost:4000
```

Check it's running: `GET http://localhost:4000/api/health`

## Scripts

| Script              | Description                                    |
| ------------------- | ---------------------------------------------- |
| `npm run dev`       | Start in watch mode with `tsx`                 |
| `npm run build`     | Compile TypeScript to `dist/`                  |
| `npm start`         | Run the compiled server                        |
| `npm run typecheck` | Type-check without emitting                    |

## Environment variables

| Name          | Default                 | Description                          |
| ------------- | ----------------------- | ------------------------------------ |
| `NODE_ENV`    | `development`           | `development` / `production`         |
| `PORT`        | `4000`                  | HTTP port                            |
| `CORS_ORIGIN` | `http://localhost:3000` | Comma-separated list of allowed origins |

## Project structure

```
src/
├── app.ts                  # Express app factory (middleware + routes)
├── server.ts               # Entry point: starts HTTP server, graceful shutdown
├── config/env.ts           # Typed environment config
├── middleware/
│   └── error-handler.ts    # 404 + centralized error handler
├── routes/
│   ├── index.ts            # Mounts all routers under /api
│   └── health.routes.ts    # GET /api/health
└── utils/http-error.ts     # HttpError class for throwing typed HTTP errors
```

## Adding a route

1. Create `src/routes/<feature>.routes.ts` exporting a `Router`.
2. Mount it in `src/routes/index.ts`: `apiRouter.use("/<feature>", featureRouter);`
3. Throw `new HttpError(400, "message")` from handlers. Express 5 forwards errors from async handlers to the error middleware automatically.
