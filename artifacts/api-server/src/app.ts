import express, { type Express } from "express";

import pinoHttp from "pino-http";

import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          route: req.route?.path,
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.disable("x-powered-by");
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  res.set("X-Content-Type-Options", "nosniff");
  next();
}, router);
app.use((_req, res) => { res.status(404).json({ error: "Route not found" }); });
app.use(((err, _req, res, _next) => {
  const timeout = err?.name === "TimeoutError";
  const badInput = err instanceof URIError;
  res.status(badInput ? 400 : timeout ? 504 : 502).json({
    error: badInput ? "Invalid path" : timeout ? "Provider timeout" : "Provider unavailable",
  });
}) satisfies express.ErrorRequestHandler);

export default app;
