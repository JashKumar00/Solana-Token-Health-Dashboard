import { Router, type IRouter } from "express";

const router: IRouter = Router();

const JUPITER_API_BASE = "https://api.jup.ag";
const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
for (const param of ["mintAddress", "walletAddress"]) {
  router.param(param, (_req, res, next, value) => {
    if (!address.test(value)) { res.status(400).json({ error: "Invalid Solana address" }); return; }
    next();
  });
}

type ProviderResult = { data: unknown; status: number };
const cache = new Map<string, { expires: number; result: Promise<ProviderResult> }>();

// Reuse simultaneous metadata and price requests. Never cache wallet balances.
function jupiterFetch(path: string): Promise<ProviderResult> {
  const cacheable = path.startsWith("/ultra/v1/search?");
  const hit = cacheable && cache.get(path);
  if (hit && hit.expires > Date.now()) return hit.result;
  const result = (async () => {
    const key = process.env.JUPITER_API_KEY?.trim();
    const response = await fetch(JUPITER_API_BASE + path, {
      headers: key ? { "x-api-key": key } : {},
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    return { status: response.status, data: response.ok ? await response.json() : null };
  })();
  if (cacheable) {
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(path, { expires: Date.now() + 10000, result });
    const drop = () => { if (cache.get(path)?.result === result) cache.delete(path); };
    void result.then(r => { if (r.status !== 200) drop(); }, drop);
  }
  return result;
}

function mapTokenFromUltra(t: Record<string, unknown>) {
  return {
    address: t["id"] ?? t["address"] ?? "",
    name: t["name"] ?? "",
    symbol: t["symbol"] ?? "",
    logoURI: t["icon"] ?? t["logoURI"] ?? null,
    verified: t["isVerified"] ?? false,
    decimals: t["decimals"] ?? 0,
    tags: Array.isArray(t["tags"]) ? t["tags"] : [],
    organicScore:
      t["organicScore"] != null ? Number(t["organicScore"]) : null,
    organicScoreLabel: t["organicScoreLabel"] ?? null,
    daily_volume: t.stats24h && typeof t.stats24h === "object"
      ? Number((t.stats24h as Record<string, unknown>).buyVolume ?? 0)
        + Number((t.stats24h as Record<string, unknown>).sellVolume ?? 0)
      : null,
    created_at: t["createdAt"] ?? null,
    market_cap: t["mcap"] ?? null,
    fdv: t["fdv"] ?? null,
    holder_count: t["holderCount"] ?? null,
    liquidity: t["liquidity"] ?? null,
    usdPrice: t["usdPrice"] ?? null,
    stats5m: t["stats5m"] ?? null,
    stats1h: t["stats1h"] ?? null,
    stats6h: t["stats6h"] ?? null,
    stats24h: t["stats24h"] ?? null,
    circSupply: t["circSupply"] ?? null,
    totalSupply: t["totalSupply"] ?? null,
    audit: t["audit"] ?? null,
    twitter: t["twitter"] ?? null,
    website: t["website"] ?? null,
    discord: t["discord"] ?? null,
  };
}

router.get("/jupiter/search", async (req, res): Promise<void> => {
  const query = req.query["query"];
  if (typeof query !== "string" || !query.trim() || query.length > 100) {
    res.status(400).json({ error: "query parameter is required" });
    return;
  }

  const { data, status } = await jupiterFetch(
    `/ultra/v1/search?query=${encodeURIComponent(query)}`
  );

  if (status === 401 || status === 403) {
    res.status(500).json({
      error: `Jupiter API returned ${status} — check your API key`,
    });
    return;
  }
  if (status === 429) {
    res.status(429).json({
      error: "Jupiter API rate limit hit — try again in a few seconds",
    });
    return;
  }
  if (status !== 200) {
    res.status(status).json({
      error: `Jupiter API returned ${status}`,
    });
    return;
  }

  const tokenList: unknown[] = Array.isArray(data) ? data : [];

  const results = tokenList.map((token: unknown) => {
    const t = token as Record<string, unknown>;
    return {
      address: t["id"] ?? t["address"] ?? "",
      name: t["name"] ?? "",
      symbol: t["symbol"] ?? "",
      logoURI: t["icon"] ?? t["logoURI"] ?? null,
      verified: t["isVerified"] ?? false,
      decimals: t["decimals"] ?? 0,
      tags: Array.isArray(t["tags"]) ? t["tags"] : [],
      organicScore:
        t["organicScore"] != null ? Number(t["organicScore"]) : null,
      daily_volume: null,
    };
  });

  res.json({ results, rawResponse: data });
});

router.get(
  "/jupiter/token/:mintAddress",
  async (req, res): Promise<void> => {
    const rawParam = req.params["mintAddress"];
    const mintAddress = Array.isArray(rawParam) ? rawParam[0] : rawParam;

    if (!mintAddress) {
      res.status(400).json({ error: "mintAddress is required" });
      return;
    }

    const { data, status } = await jupiterFetch(
      `/ultra/v1/search?query=${mintAddress}`
    );

    if (status === 401 || status === 403) {
      res.status(500).json({
        error: `Jupiter API returned ${status} — check your API key`,
      });
      return;
    }
    if (status === 429) {
      res.status(429).json({
        error: "Jupiter API rate limit hit — try again in a few seconds",
      });
      return;
    }
    if (status !== 200) {
      res.status(status).json({
        error: `Jupiter API returned ${status}`,
      });
      return;
    }

    const tokenList: unknown[] = Array.isArray(data) ? data : [];

    const exact = tokenList.find((token: unknown) => {
      const t = token as Record<string, unknown>;
      return t["id"] === mintAddress || t["address"] === mintAddress;
    }) as Record<string, unknown> | undefined;

    if (!exact) {
      res.status(404).json({ error: "No matching token found" });
      return;
    }

    const metadata = { ...mapTokenFromUltra(exact), rawResponse: data };
    res.json(metadata);
  }
);

router.get(
  "/jupiter/price/:mintAddress",
  async (req, res): Promise<void> => {
    const rawParam = req.params["mintAddress"];
    const mintAddress = Array.isArray(rawParam) ? rawParam[0] : rawParam;

    if (!mintAddress) {
      res.status(400).json({ error: "mintAddress is required" });
      return;
    }

    const searchResult = await jupiterFetch(
      `/ultra/v1/search?query=${mintAddress}`
    );

    if (
      searchResult.status === 200 &&
      Array.isArray(searchResult.data) &&
      searchResult.data.length > 0
    ) {
      const tokens = searchResult.data as Record<string, unknown>[];
      const exact = tokens.find(
        (t) => t["id"] === mintAddress || t["address"] === mintAddress
      );
      const token = exact;

      if (token && token["usdPrice"] != null) {
        res.json({
          mintAddress,
          price: String(token["usdPrice"]),
          priceData: {
            id: mintAddress,
            type: "derivedPrice",
            price: String(token["usdPrice"]),
            extraInfo: {
              stats5m: token["stats5m"] ?? null,
              stats1h: token["stats1h"] ?? null,
            },
          },
          timeTaken: null,
          rawResponse: searchResult.data,
        });
        return;
      }
    }

    // Never assume nine decimals or substitute another token's quote.
    res.status(searchResult.status === 200 ? 404 : searchResult.status)
      .json({ error: "No verified price available for this address" });
  }
);

const geckoFetch = async (path: string) => {
  const url = `https://api.geckoterminal.com${path}`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(8000), redirect: "error",
    headers: { "Accept": "application/json;version=20230302" },
  });
  const data = await response.json();
  return { data, status: response.status };
};

const RESOLUTION_MAP: Record<string, { timeframe: string; aggregate: number }> = {
  "1m":  { timeframe: "minute", aggregate: 1 },
  "5m":  { timeframe: "minute", aggregate: 5 },
  "15m": { timeframe: "minute", aggregate: 15 },
  "1h":  { timeframe: "hour",   aggregate: 1 },
  "4h":  { timeframe: "hour",   aggregate: 4 },
  "1d":  { timeframe: "day",    aggregate: 1 },
};

router.get(
  "/jupiter/ohlcv/:mintAddress",
  async (req, res): Promise<void> => {
    const rawParam = req.params["mintAddress"];
    const mintAddress = Array.isArray(rawParam) ? rawParam[0] : rawParam;
    const resolution = (req.query["resolution"] as string) ?? "1h";
    const bars = Math.min(Number(req.query["bars"] ?? 1000), 1000);

    if (!mintAddress) {
      res.status(400).json({ error: "mintAddress is required" });
      return;
    }

    if (!Number.isInteger(bars) || bars < 1 || typeof resolution !== "string" || !Object.hasOwn(RESOLUTION_MAP, resolution)) {
      res.status(400).json({ error: "Invalid candle interval or count" });
      return;
    }
    const resConfig = RESOLUTION_MAP[resolution];

    // Get best pair from DexScreener
    const { data: dexData, status: dexStatus } = await dexScreenerFetch(
      `/latest/dex/tokens/${mintAddress}`
    );

    if (dexStatus !== 200) {
      res.status(dexStatus).json({ error: `DexScreener returned ${dexStatus}` });
      return;
    }

    const dexResult = dexData as { pairs?: Array<{ dexId: string; pairAddress: string; liquidity?: { usd?: number }; chainId?: string }> };
    const pairs = dexResult.pairs ?? [];
    const solanaPairs = pairs.filter(p => !p.chainId || p.chainId === "solana");

    if (solanaPairs.length === 0) {
      res.status(404).json({ error: "No Solana trading pairs found" });
      return;
    }

    const bestPair = [...solanaPairs].sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];

    // Fetch OHLCV from GeckoTerminal
    const { data: geckoData, status: geckoStatus } = await geckoFetch(
      `/api/v2/networks/solana/pools/${bestPair.pairAddress}/ohlcv/${resConfig.timeframe}?aggregate=${resConfig.aggregate}&limit=${bars}&currency=usd&token=base`
    );

    if (geckoStatus !== 200) {
      res.status(geckoStatus).json({ error: `GeckoTerminal returned ${geckoStatus}` });
      return;
    }

    const raw = geckoData as { data?: { attributes?: { ohlcv_list?: number[][] } } };
    const ohlcvList = raw.data?.attributes?.ohlcv_list ?? [];

    // GeckoTerminal returns newest first — sort ascending by time
    const candles = ohlcvList
      .map((c: number[]) => ({
        time: c[0]!,   // GeckoTerminal already returns Unix seconds
        open: c[1]!,
        high: c[2]!,
        low: c[3]!,
        close: c[4]!,
        volume: c[5]!,
      }))
      .sort((a: {time:number}, b: {time:number}) => a.time - b.time);

    res.json({
      mintAddress,
      pairAddress: bestPair.pairAddress,
      dexId: bestPair.dexId,
      resolution,
      bars: candles.length,
      candles,
    });
  }
);

const dexScreenerFetch = async (path: string) => {
  const url = `https://api.dexscreener.com${path}`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(8000), redirect: "error",
    headers: { "Accept": "application/json" },
  });
  const data = await response.json();
  return { data, status: response.status };
};

router.get(
  "/jupiter/market/:mintAddress",
  async (req, res): Promise<void> => {
    const rawParam = req.params["mintAddress"];
    const mintAddress = Array.isArray(rawParam) ? rawParam[0] : rawParam;

    if (!mintAddress) {
      res.status(400).json({ error: "mintAddress is required" });
      return;
    }

    const { data, status } = await dexScreenerFetch(
      `/latest/dex/tokens/${mintAddress}`
    );

    if (status !== 200) {
      res.status(status).json({ error: `DexScreener returned ${status}` });
      return;
    }

    const result = data as {
      pairs: Array<{
        dexId: string;
        pairAddress: string;
        url?: string;
        priceUsd?: string;
        priceNative?: string;
        priceChange?: { m5?: number; h1?: number; h6?: number; h24?: number };
        txns?: { m5?: { buys: number; sells: number }; h1?: { buys: number; sells: number }; h6?: { buys: number; sells: number }; h24?: { buys: number; sells: number } };
        volume?: { m5?: number; h1?: number; h6?: number; h24?: number };
        liquidity?: { usd?: number; base?: number; quote?: number };
        fdv?: number;
        marketCap?: number;
        pairCreatedAt?: number;
      }>;
    };

    const pairs = result.pairs ?? [];

    if (pairs.length === 0) {
      res.status(404).json({ error: "No trading pairs found for this token" });
      return;
    }

    const sortedByLiquidity = [...pairs].sort(
      (a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0)
    );

    const bestPair = sortedByLiquidity[0];

    const aggregate = (key: "m5" | "h1" | "h6" | "h24") => {
      let buys = 0, sells = 0, volume = 0, priceChange = null as number | null;
      const pairsWithData = pairs.filter(p => p.txns?.[key]);
      for (const p of pairsWithData) {
        buys += p.txns?.[key]?.buys ?? 0;
        sells += p.txns?.[key]?.sells ?? 0;
        volume += p.volume?.[key] ?? 0;
      }
      if (bestPair?.priceChange?.[key] != null) priceChange = bestPair.priceChange[key] ?? null;
      return { buys, sells, volume: volume > 0 ? volume : null, priceChange };
    };

    const topPairs = sortedByLiquidity.slice(0, 10).map(p => ({
      dexId: p.dexId,
      pairAddress: p.pairAddress,
      priceUsd: p.priceUsd ?? null,
      liquidity: p.liquidity?.usd ?? null,
      volume24h: p.volume?.h24 ?? null,
      txns24h: {
        buys: p.txns?.h24?.buys ?? 0,
        sells: p.txns?.h24?.sells ?? 0,
      },
      priceChange24h: p.priceChange?.h24 ?? null,
      url: p.url ?? null,
    }));

    const totalLiquidity = pairs.reduce((sum, p) => sum + (p.liquidity?.usd ?? 0), 0);

    res.json({
      mintAddress,
      bestPriceUsd: bestPair?.priceUsd ?? null,
      priceChanges: {
        m5: bestPair?.priceChange?.m5 ?? null,
        h1: bestPair?.priceChange?.h1 ?? null,
        h6: bestPair?.priceChange?.h6 ?? null,
        h24: bestPair?.priceChange?.h24 ?? null,
      },
      txns: {
        m5: aggregate("m5"),
        h1: aggregate("h1"),
        h6: aggregate("h6"),
        h24: aggregate("h24"),
      },
      volume: {
        m5: pairs.reduce((s, p) => s + (p.volume?.m5 ?? 0), 0) || null,
        h1: pairs.reduce((s, p) => s + (p.volume?.h1 ?? 0), 0) || null,
        h6: pairs.reduce((s, p) => s + (p.volume?.h6 ?? 0), 0) || null,
        h24: pairs.reduce((s, p) => s + (p.volume?.h24 ?? 0), 0) || null,
      },
      topPairs,
      totalLiquidityUsd: totalLiquidity > 0 ? totalLiquidity : null,
      pairCount: pairs.length,
    });
  }
);

router.get(
  "/jupiter/wallet/:walletAddress",
  async (req, res): Promise<void> => {
    const rawParam = req.params["walletAddress"];
    const walletAddress = Array.isArray(rawParam) ? rawParam[0] : rawParam;

    if (!walletAddress) {
      res.status(400).json({ error: "walletAddress is required" });
      return;
    }

    const { data: balanceData, status: balanceStatus } = await jupiterFetch(
      `/ultra/v1/balances/${walletAddress}`
    );

    if (balanceStatus === 401 || balanceStatus === 403) {
      res.status(500).json({
        error: `Jupiter API returned ${balanceStatus} — check your API key`,
      });
      return;
    }
    if (balanceStatus === 429) {
      res.status(429).json({
        error: "Jupiter API rate limit hit — try again in a few seconds",
      });
      return;
    }
    if (balanceStatus !== 200) {
      res.status(balanceStatus).json({
        error: `Jupiter API returned ${balanceStatus}`,
      });
      return;
    }

    const balances = balanceData as Record<
      string,
      { amount: string; uiAmount: number; slot: number; isFrozen: boolean }
    >;

    const mintKeys = Object.keys(balances).filter(
      (k) =>
        k !== "SOL" &&
        balances[k].uiAmount > 0
    );

    const solBalance = balances["SOL"];

    const topMints = mintKeys
      .sort((a, b) => balances[b].uiAmount - balances[a].uiAmount)
      .slice(0, 25);

    const metadataMap: Record<string, Record<string, unknown>> = {};

    const solMint = "So11111111111111111111111111111111111111112";
    const ids = topMints.filter(mint => address.test(mint));
    if (solBalance) ids.push(solMint);
    if (ids.length) {
      try {
        const { data } = await jupiterFetch("/tokens/v2/search?query=" + ids.join(","));
        if (Array.isArray(data)) {
          for (const token of data) {
            if (ids.includes(token?.id)) metadataMap[token.id] = token;
          }
        }
      } catch {
        // Return quantities with unknown valuations if pricing is unavailable.
      }
    }

    const holdings: Array<{
      mint: string;
      amount: string;
      uiAmount: number;
      name: string | null;
      symbol: string | null;
      logoURI: string | null;
      verified: boolean | null;
      usdPrice: number | null;
      usdValue: number | null;
      organicScore: number | null;
      decimals: number | null;
      isFrozen: boolean;
    }> = [];

    if (solBalance && (solBalance.uiAmount > 0 || mintKeys.length === 0)) {
      const resolvedSolPrice = Number(metadataMap[solMint]?.usdPrice) || null;

      holdings.push({
        mint: "SOL",
        amount: String(solBalance.amount),
        uiAmount: solBalance.uiAmount,
        name: "Solana",
        symbol: "SOL",
        logoURI:
          "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png",
        verified: true,
        usdPrice: resolvedSolPrice,
        usdValue:
          resolvedSolPrice != null
            ? solBalance.uiAmount * resolvedSolPrice
            : null,
        organicScore: 98,
        decimals: 9,
        isFrozen: solBalance.isFrozen,
      });
    }

    for (const mint of topMints) {
      const bal = balances[mint];
      const meta = metadataMap[mint];
      const usdPrice = meta ? Number(meta["usdPrice"] ?? 0) || null : null;
      const usdValue =
        usdPrice != null ? bal.uiAmount * usdPrice : null;

      holdings.push({
        mint,
        amount: String(bal.amount),
        uiAmount: bal.uiAmount,
        name: meta ? (meta["name"] as string) ?? null : null,
        symbol: meta ? (meta["symbol"] as string) ?? null : null,
        logoURI: meta ? ((meta["icon"] ?? meta["logoURI"]) as string) ?? null : null,
        verified: meta ? (meta["isVerified"] as boolean) ?? null : null,
        usdPrice,
        usdValue,
        organicScore: meta
          ? Number(meta["organicScore"] ?? 0) || null
          : null,
        decimals: meta ? Number(meta["decimals"] ?? 0) || null : null,
        isFrozen: bal.isFrozen,
      });
    }

    holdings.sort((a, b) => {
      const valA = a.usdValue ?? -1;
      const valB = b.usdValue ?? -1;
      if (valB !== valA) return valB - valA;
      return b.uiAmount - a.uiAmount;
    });

    const totalUsdValue = holdings.reduce(
      (sum, h) => (h.usdValue != null ? sum + h.usdValue : sum),
      0
    );

    res.json({
      walletAddress,
      totalUsdValue: totalUsdValue > 0 ? totalUsdValue : null,
      tokenCount: holdings.length,
      holdings,
      rawBalances: balanceData,
    });
  }
);

export default router;
