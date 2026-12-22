import { test, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import app from "../.vercel/output/functions/api.func/index.cjs";

const sol = "So11111111111111111111111111111111111111112";
const other = "1".repeat(32);
const http = global.fetch;
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
after(() => { global.fetch = http; server.close(); });
const base = "http://127.0.0.1:" + server.address().port + "/api/";
const get = path => http(base + path);
const calls = [];
delete process.env.JUPITER_API_KEY;
global.fetch = async (url, init) => {
  const u = new URL(url);
  calls.push({ u, init });
  const q = u.searchParams.get("query");
  if (q === "slow") throw new DOMException("timeout", "TimeoutError");
  if (q === "busy") return Response.json({ private: "hidden" }, { status: 429 });
  if (u.pathname.includes("balances")) return Response.json({ SOL: { uiAmount: 2, amount: "2000000000" } });
  if (u.hostname === "api.dexscreener.com") return Response.json({ pairs: [{ pairAddress: sol, chainId: "solana", priceUsd: "10" }] });
  if (u.hostname === "api.geckoterminal.com") return Response.json({ data: { attributes: { ohlcv_list: [[2,1,2,1,2,5],[1,1,2,1,2,5]] } } });
  return Response.json([{ id: sol, usdPrice: 10, symbol: "SOL", stats24h: { buyVolume: 4, sellVolume: 5 } }]);
};

test("health and input validation", async () => {
  assert.deepEqual(await (await get("healthz")).json(), { status: "ok" });
  for (const path of ["search", "wallet/bad", "token/bad", "ohlcv/" + sol + "?bars=-2", "ohlcv/" + sol + "?resolution=constructor"]) {
    assert.equal((await get("jupiter/" + path)).status, 400);
  }
  assert.equal(calls.length, 0);
});
test("search and exact match pricing share a keyless metadata request", async () => {
  const query = await (await get("jupiter/search?query=SOL")).json();
  assert.equal(query.results[0].address, sol);
  const token = await (await get("jupiter/token/" + sol)).json();
  assert.equal(token.daily_volume, 9);
  assert.equal((await (await get("jupiter/price/" + sol)).json()).price, "10");
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => !c.init.headers["x-api-key"]));
  for (const type of ["price", "token"]) assert.equal((await get("jupiter/" + type + "/" + other)).status, 404);
});
test("private header stays on Jupiter and provider errors are sanitized", async () => {
  process.env.JUPITER_API_KEY = "unit-test-only";
  const busy = await get("jupiter/search?query=busy");
  assert.equal(busy.status, 429);
  assert.equal(calls.at(-1).init.headers["x-api-key"], "unit-test-only");
  assert.doesNotMatch(await busy.text(), /hidden|unit-test-only/);
  assert.equal((await get("jupiter/search?query=slow")).status, 504);
  const bars = await (await get("jupiter/ohlcv/" + sol)).json();
  assert.deepEqual(bars.candles.map(c => c.time), [1,2]);
  assert.equal((await get("jupiter/market/" + sol)).status, 200);
  assert.ok(calls.filter(c => c.u.hostname !== "api.jup.ag").every(c => !c.init.headers["x-api-key"]));
});
test("wallet enriches holdings with one batched lookup", async () => {
  const count = calls.length;
  const wallet = await (await get("jupiter/wallet/" + other)).json();
  assert.equal(wallet.totalUsdValue, 20);
  assert.equal(calls.length - count, 2);
});
