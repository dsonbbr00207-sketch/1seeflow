const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function extractGeminiText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p) => p && typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) {
    return jsonResponse({ ok: false, error: '未配置 GEMINI_API_KEY 环境变量' }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: '请求体不是合法 JSON' }, 400);
  }

  const chunk = String(body?.chunk || '').trim();
  if (!chunk) {
    return jsonResponse({ ok: false, error: '缺少 chunk 参数' }, 400);
  }

  const prompt = [
    `为英文语块 "${chunk}" 提供简明中文释义和 2 条自然、礼貌的日常美式口语例句（避免书面腔或翻译腔）。`,
    '只返回 JSON：{"zone":"spoken|written","meaning":"中文释义","examples":[{"en":"例句1","cn":"中文1"},{"en":"例句2","cn":"中文2"}]}'
  ].join('\n');

  const payload = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.5,
      maxOutputTokens: 256,
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: 'MINIMAL' }
    }
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

  try {
    const res = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const errMsg = data?.error?.message || `Gemini API HTTP ${res.status}`;
      return jsonResponse({ ok: false, error: `AI 调用异常: ${errMsg}` }, 502);
    }

    const rawText = extractGeminiText(data);
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return jsonResponse({ ok: false, error: 'AI 返回格式异常' }, 502);
    }

    const parsed = JSON.parse(jsonMatch[0]);
    const examples = Array.isArray(parsed.examples)
      ? parsed.examples
          .filter((ex) => ex && ex.en)
          .map((ex) => ({ en: String(ex.en).trim(), cn: String(ex.cn || '').trim() }))
          .slice(0, 3)
      : [];

    return jsonResponse({
      ok: true,
      zone: parsed.zone === 'written' ? 'written' : 'spoken',
      meaning: String(parsed.meaning || '').trim(),
      examples,
      model: GEMINI_MODEL
    });
  } catch (err) {
    const msg = err?.name === 'AbortError' ? '上游响应超时（12s）' : (err?.message || String(err));
    return jsonResponse({ ok: false, error: `AI 调用异常: ${msg}` }, 502);
  } finally {
    clearTimeout(timer);
  }
}
