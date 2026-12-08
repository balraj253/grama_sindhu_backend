import type { ErrorRequestHandler, RequestHandler } from "express";
import { isProduction } from "../config/env.js";
import { HttpError } from "../utils/http-error.js";

export const notFound: RequestHandler = (req, _res, next) => {
  next(new HttpError(404, `Route not found: ${req.method} ${req.originalUrl}`));
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  const status = err instanceof HttpError ? err.status : 500;
  const message =
    status === 500 && isProduction ? "Internal Server Error" : (err as Error).message;

  if (status >= 500) {
    console.error(err);
  }

  res.status(status).json({
    error: {
      message,
      ...(err instanceof HttpError && err.details !== undefined ? { details: err.details } : {}),
      ...(!isProduction && status >= 500 ? { stack: (err as Error).stack } : {}),
    },
  });
};
