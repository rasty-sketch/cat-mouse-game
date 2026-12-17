import {
  DEFAULT_CAT_MOUSE_PROGRAM_ID,
  DEFAULT_SOLANA_RPC_URL,
  MIN_FEE_PAYER_BALANCE_LAMPORTS,
  fetchSolanaBalanceLamports,
  parseFeePayerKeypairJson,
  validateAndCoSignTx,
} from "./cosigner";
export { CoordinatorHub } from "./hub";

const MAX_COSIGN_BODY_BYTES = 8192;

function allowedOriginFor(request: Request, env: Env): string {
  const origin = request.headers.get("Origin");
  if (!origin) return "*";

  // Allow same-origin requests unconditionally
  try {
    if (origin === new URL(request.url).origin) {
      return origin;
    }
  } catch {
    // Ignore parse error
  }

  const configured = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (configured.length === 0 || configured.includes("*")) {
    return "*";
  }
  if (configured.includes(origin)) {
    return origin;
  }
  // Allow *.workers.dev previews or GitHub Pages seamlessly
  if (origin.endsWith(".workers.dev") || origin === "https://rasty-sketch.github.io") {
    return origin;
  }
  return configured[0];
}

function corsHeaders(request: Request, env: Env): Headers {
  const h = new Headers();
  h.set("Access-Control-Allow-Origin", allowedOriginFor(request, env));
  h.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  h.set("Access-Control-Allow-Headers", "Content-Type");
  h.set("Vary", "Origin");
  return h;
}

function jsonWithCors(
  request: Request,
  env: Env,
  body: unknown,
  status = 200,
): Response {
  const headers = corsHeaders(request, env);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(body), { status, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      const feePayer = parseFeePayerKeypairJson(env.COORDINATOR_KEYPAIR_JSON);
      const hub = env.COORDINATOR_HUB.getByName("global-v2");
      let stats = { online_count: 0, waiting: [] as unknown[] };
      try {
        stats = await hub.getStats();
      } catch (err) {
        console.error(
          JSON.stringify({
            event: "health_hub_error",
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
      const rpcUrl = env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL;
      const balanceLamports = feePayer
        ? await fetchSolanaBalanceLamports(rpcUrl, feePayer.publicKeyBase58)
        : null;
      const funded =
        balanceLamports === null
          ? Boolean(feePayer)
          : balanceLamports >= MIN_FEE_PAYER_BALANCE_LAMPORTS;

      return jsonWithCors(request, env, {
        ok: true,
        service: "cat-mouse-coordinator",
        fee_payer_pubkey: feePayer?.publicKeyBase58 ?? "",
        fee_payer_balance_sol:
          balanceLamports !== null ? Number((balanceLamports / 1e9).toFixed(6)) : null,
        cosign_enabled: Boolean(feePayer && funded),
        program_id: env.CAT_MOUSE_PROGRAM_ID || DEFAULT_CAT_MOUSE_PROGRAM_ID,
        online_count: stats.online_count,
        waiting_count: stats.waiting.length,
      });
    }

    if (url.pathname === "/api/lobby" && request.method === "GET") {
      const hub = env.COORDINATOR_HUB.getByName("global-v2");
      const stats = await hub.getStats();
      return jsonWithCors(request, env, {
        ok: true,
        online_count: stats.online_count,
        waiting: stats.waiting,
      });
    }

    if (url.pathname === "/api/cosign" && request.method === "POST") {
      const feePayer = parseFeePayerKeypairJson(env.COORDINATOR_KEYPAIR_JSON);
      if (!feePayer) {
        return jsonWithCors(
          request,
          env,
          {
            error:
              "coordinator fee-payer keypair is not configured; use direct wallet fallback",
          },
          503,
        );
      }

      const contentLen = Number(request.headers.get("Content-Length") || 0);
      if (contentLen > MAX_COSIGN_BODY_BYTES) {
        return jsonWithCors(request, env, { error: "request payload too large" }, 413);
      }

      let rawBody: string;
      try {
        const bytes = new Uint8Array(await request.arrayBuffer());
        if (bytes.byteLength > MAX_COSIGN_BODY_BYTES) {
          return jsonWithCors(request, env, { error: "request payload too large" }, 413);
        }
        rawBody = new TextDecoder().decode(bytes);
      } catch {
        return jsonWithCors(request, env, { error: "failed to read request body" }, 400);
      }

      let parsed: { tx_base64?: unknown };
      try {
        parsed = JSON.parse(rawBody) as { tx_base64?: unknown };
      } catch {
        return jsonWithCors(request, env, { error: "invalid JSON body" }, 400);
      }
      if (typeof parsed.tx_base64 !== "string" || !parsed.tx_base64) {
        return jsonWithCors(request, env, { error: "missing tx_base64 field" }, 400);
      }

      const programId = env.CAT_MOUSE_PROGRAM_ID || DEFAULT_CAT_MOUSE_PROGRAM_ID;
      try {
        const res = await validateAndCoSignTx(parsed.tx_base64, feePayer, programId);
        const clientIp =
          request.headers.get("CF-Connecting-IP") ||
          request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
          "unknown";
        const hub = env.COORDINATOR_HUB.getByName("global-v2");
        const quota = await hub.checkAndRecordCosignQuota(res.kind, clientIp, res.actorPubkey);
        if (!quota.allowed) {
          console.error(
            JSON.stringify({
              event: "cosign_rate_limited",
              kind: res.kind,
              actor: res.actorPubkey,
              reason: quota.reason,
            }),
          );
          return jsonWithCors(
            request,
            env,
            { error: quota.reason || "rate limit exceeded" },
            429,
          );
        }
        console.log(
          JSON.stringify({
            event: "cosign_ok",
            kind: res.kind,
            actor: res.actorPubkey,
            sponsored_lamports: res.sponsoredLamports,
            fee_payer: feePayer.publicKeyBase58,
          }),
        );
        return jsonWithCors(
          request,
          env,
          { signed_tx_base64: res.signedTxBase64, kind: res.kind },
          200,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(JSON.stringify({ event: "cosign_rejected", error: message }));
        return jsonWithCors(request, env, { error: message }, 400);
      }
    }

    if (url.pathname === "/ws") {
      const hub = env.COORDINATOR_HUB.getByName("global-v2");
      return hub.fetch(request);
    }

    // Serve static frontend SPA assets (index.html, JS, WASM, /metadata/*)
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
