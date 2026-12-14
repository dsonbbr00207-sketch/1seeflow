const GEMINI_MODEL = 'gemini-3.8-flash';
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
    `请为英文语块 "${chunk}" 提供简明准确的中文释义，并生成 2 条自然、礼貌、贴近日常美式口语或职场沟通的例句（不要书面腔、翻译腔或生硬套话）。`,
    '严格只返回 JSON 对象，字段如下：',
    '{ "zone": "spoken 或 written", "meaning": "简明纯中文释义", "examples": [ { "en": "英文例句1", "cn": "自然中文翻译1" }, { "en": "英文例句2", "cn": "自然中文翻译2" } ] }'
  ].join('\n');

  const payload = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.6,
      responseMimeType: 'application/json',
      thinkingConfig: { thinkingLevel: 'LOW' }
    }
  };

  try {
    const res = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(payload)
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
    return jsonResponse({ ok: false, error: `AI 调用异常: ${err?.message || String(err)}` }, 502);
  }
}