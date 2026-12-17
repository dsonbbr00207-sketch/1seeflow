// Cloudflare Pages Function: POST /api/eval-scenario
// Evaluates a user's spoken/typed L1 scenario response for:
//   1. intentClarity (0-100, >= 80 = mastered)
//   2. completeness (0-100, scenario & skeleton coverage)
//   3. naturalness (0-100, reference only)
//   4. betterVersion (1 short natural rewrite)
//   5. reason (1 concise Chinese sentence)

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

function clampScore(n, fallback = 0) {
  const num = Math.round(Number(n));
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, num));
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

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const body = await request.json().catch(() => ({}));

    const scenario = String(body.scenario || "").trim().slice(0, 200);
    const skeleton = String(body.skeleton || "").trim().slice(0, 80);
    const hints = Array.isArray(body.hints) ? body.hints.map(h => String(h).trim()).filter(Boolean).slice(0, 5) : [];
    const reference = String(body.reference || "").trim().slice(0, 400);
    const userText = String(body.userText || "").trim().slice(0, 500);

    if (!scenario || !userText) {
      return jsonResponse({ ok: false, error: "缺少情景或用户表达内容" }, 400);
    }

    const apiKey = env.GEMINI_API_KEY || env.GOOGLE_API_KEY || "";
    if (!apiKey) {
      return jsonResponse({ ok: false, error: "未配置 GEMINI_API_KEY 环境变量" }, 500);
    }

    const prompt = [
      "你是美式口语教练。请只评估用户针对日常情景的英文口语表达，严格输出纯 JSON，不要输出任何额外文字或 markdown 代码块。",
      "",
      `情景（中文）：${scenario}`,
      `意图骨架：${skeleton || "结论 + 原因"}`,
      `参考提示语块：${hints.join(", ") || "无"}`,
      `参考地道示范：${reference || "无"}`,
      `用户实际说出：${userText}`,
      "",
      "评分硬锚点：",
      "- intentClarity（意图清楚度，0-100 整数）：只看母语者是否不用追问就能秒懂核心意图和原因。",
      "  * 80-100：核心决定/状态和原因都说清楚，即便有小语法瑕疵或表达不够地道也算清楚。",
      "  * 50-79：大意勉强能猜，但表述容易误解或不够明确。",
      "  * 0-49：明显跑偏、太短没表达清楚或无法理解。",
      "- completeness（完成度，0-100 整数）：只看是否把情景里的所有关键信息点和意图骨架各部分都交代完整（不漏掉前置原因、行动或细节）。",
      "  * 85-100：情景关键点与骨架各部分全部覆盖，无明显遗漏。",
      "  * 50-84：说出了主要动作/意图，但漏掉了部分原因、条件或次要信息。",
      "  * 0-49：只说了半截或遗漏了核心部分。",
      "- naturalness（地道度，0-100 整数）：只看用词和句式是否像自然的美式日常口语（仅作参考，不影响过关）。",
      "- reason（1 句极简中文说明，不超过 28 字）：直接说哪里清楚、漏了什么或差在哪，不写长篇语法分析。",
      "- betterVersion（1-2 句极简自然美式英文改写）：贴合用户原意，优先自然融入提示语块，不要写长段。",
      "",
      '输出 JSON 格式：{"intentClarity":85,"completeness":90,"naturalness":72,"reason":"决定和原因都交代完整，表达略直译。","betterVersion":"..."}'
    ].join("\n");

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
              maxOutputTokens: 240,
            },
          }),
        });

        if (!resp.ok) {
          lastErr = `${model}: HTTP ${resp.status}`;
          continue;
        }

        const data = await resp.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
        const parsed = extractJson(rawText);
        if (!parsed) {
          lastErr = `${model}: invalid JSON`;
          continue;
        }

        const intentClarity = clampScore(parsed.intentClarity, 70);
        const completeness = clampScore(parsed.completeness, intentClarity);
        const naturalness = clampScore(parsed.naturalness, 70);
        const mastered = intentClarity >= 80;
        const reason = String(parsed.reason || (mastered ? "意图表达清楚。" : "建议把骨架两步都说完整。")).trim().slice(0, 60);
        const betterVersion = String(parsed.betterVersion || reference).trim().slice(0, 260);

        return jsonResponse({
          ok: true,
          intentClarity,
          completeness,
          naturalness,
          mastered,
          reason,
          betterVersion,
          model,
        });
      } catch (e) {
        lastErr = `${model}: ${e?.message || "network error"}`;
      }
    }

    return jsonResponse({ ok: false, error: `AI 评测暂时不可用（${lastErr || "unknown"}）` }, 502);
  } catch (e) {
    return jsonResponse({ ok: false, error: e?.message || "server error" }, 500);
  }
}
