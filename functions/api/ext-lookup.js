// Cloudflare Pages Function: POST /api/ext-lookup
// Fast chunk-aware lookup endpoint for the SeeFlow Chrome/Edge Extension.
// Returns:
//   - translation: concise natural Chinese meaning
//   - phonetic: US IPA phonetic (for words / short phrases)
//   - pos: short category tag
//   - chunks: 2-3 reusable natural American English collocations / chunks

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: CORS_HEADERS });
}

function extractJson(text) {
  if (!text) return null;
  const cleaned = String(text).trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch { return null; }
  }
}

function resolveKv(env) {
  if (!env || typeof env !== "object") return null;
  for (const name of ["LEXISLAB_KV", "SEEFLOW_KV", "KV"]) {
    const c = env[name];
    if (c && typeof c.get === "function" && typeof c.put === "function") return c;
  }
  return null;
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const body = await request.json().catch(() => ({}));
    const text = String(body.text || "").trim().replace(/\s+/g, " ").slice(0, 320);
    const ctxText = String(body.context || "").trim().replace(/\s+/g, " ").slice(0, 260);

    if (!text) {
      return jsonResponse({ ok: false, error: "缺少待查询文本" }, 400);
    }

    const words = text.split(/\s+/).filter(Boolean);
    const isSentence = words.length >= 4;
    const kv = resolveKv(env);
    const cacheKey = !ctxText ? `ext_lookup_v1:${text.toLowerCase()}` : null;

    if (kv && cacheKey) {
      try {
        const cached = await kv.get(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (parsed && parsed.translation) {
            return jsonResponse({ ok: true, ...parsed, cached: true });
          }
        }
      } catch {}
    }

    const apiKey = env.GEMINI_API_KEY || env.GOOGLE_API_KEY || "";
    if (!apiKey) {
      return jsonResponse({ ok: false, error: "未配置 GEMINI_API_KEY 环境变量" }, 500);
    }

    const prompt = isSentence
      ? [
          "你是美式口语语块教练。请针对用户划选的英文句子，严格输出纯 JSON（不要 markdown 代码块或额外说明）：",
          `句子：${text}`,
          "要求：",
          "- translation：自然简洁的中文翻译。",
          "- phonetic：留空字符串 \"\"。",
          "- pos：固定填 \"整句拆解\"。",
          "- chunks：从该句中提取 2-3 个最值得复用在日常口语里的核心地道语块（优先动宾/形名/高频短语），每条含 chunk（英文原形语块）、meaning（极简中文）、example（1 句极简日常美式例句，不超过 12 词）。",
          '输出格式：{"translation":"...","phonetic":"","pos":"整句拆解","chunks":[{"chunk":"...","meaning":"...","example":"..."}]}'
        ].join("\n")
      : [
          "你是美式口语语块教练。请针对用户划选的英文单词或短语，严格输出纯 JSON（不要 markdown 代码块或额外说明）：",
          `词/短语：${text}`,
          ctxText ? `所在语境：${ctxText}` : "",
          "要求：",
          "- translation：结合语境给出最核心简洁的中文释义（不要堆砌生僻义项）。",
          "- phonetic：美式音标，如 /ˈɡroʊsəriz/（短语可留空）。",
          "- pos：简短词性，如 n. / v. / adj. / 短语。",
          "- chunks：给出 2-3 个美国人日常最常搭配使用的高频语块（优先动宾或形名搭配），每条含 chunk（英文搭配）、meaning（极简中文）、example（1 句极简日常美式例句，不超过 12 词）。",
          '输出格式：{"translation":"...","phonetic":"/../","pos":"n.","chunks":[{"chunk":"...","meaning":"...","example":"..."}]}'
        ].filter(Boolean).join("\n");

    const models = ["gemini-flash-lite-latest", "gemini-flash-latest"];
    let lastErr = "";

    for (const model of models) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const resp = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.2,
              maxOutputTokens: 320,
            },
          }),
        });

        if (!resp.ok) {
          lastErr = `${model}: HTTP ${resp.status}`;
          continue;
        }

        const data = await resp.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
        const parsed = extractJson(rawText);
        if (!parsed || !parsed.translation) {
          lastErr = `${model}: invalid JSON`;
          continue;
        }

        const cleanChunks = Array.isArray(parsed.chunks)
          ? parsed.chunks
              .filter((c) => c && c.chunk)
              .slice(0, 3)
              .map((c) => ({
                chunk: String(c.chunk).trim().slice(0, 80),
                meaning: String(c.meaning || "").trim().slice(0, 60),
                example: String(c.example || "").trim().slice(0, 140),
              }))
          : [];

        const result = {
          translation: String(parsed.translation).trim().slice(0, 300),
          phonetic: String(parsed.phonetic || "").trim().slice(0, 60),
          pos: String(parsed.pos || (isSentence ? "整句拆解" : "词汇")).trim().slice(0, 20),
          chunks: cleanChunks,
        };

        if (kv && cacheKey) {
          try {
            await kv.put(cacheKey, JSON.stringify(result), { expirationTtl: 60 * 60 * 24 * 30 });
          } catch {}
        }

        return jsonResponse({ ok: true, ...result, model, cached: false });
      } catch (e) {
        lastErr = `${model}: ${e?.message || "network error"}`;
      }
    }

    return jsonResponse({ ok: false, error: `查词服务暂时不可用（${lastErr || "unknown"}）` }, 502);
  } catch (e) {
    return jsonResponse({ ok: false, error: e?.message || "server error" }, 500);
  }
}
