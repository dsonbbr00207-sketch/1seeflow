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

  const rawMessages = Array.isArray(body?.messages) ? body.messages : [];
  if (rawMessages.length === 0) {
    return jsonResponse({ ok: false, error: '缺少 messages 参数' }, 400);
  }

  const systemParts = [];
  const contents = [];

  for (const msg of rawMessages) {
    if (!msg || typeof msg.content !== 'string') continue;
    const text = msg.content.trim();
    if (!text) continue;
    if (msg.role === 'system') {
      systemParts.push({ text });
    } else {
      contents.push({
        role: msg.role === 'assistant' || msg.role === 'model' ? 'model' : 'user',
        parts: [{ text }]
      });
    }
  }

  if (contents.length === 0) {
    return jsonResponse({ ok: false, error: 'messages 内容为空' }, 400);
  }

  const payload = {
    contents,
    generationConfig: {
      temperature: 0.7,
      thinkingConfig: { thinkingLevel: 'LOW' }
    }
  };

  if (systemParts.length > 0) {
    payload.systemInstruction = { parts: systemParts };
  }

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
      return jsonResponse({ ok: false, error: errMsg }, res.status >= 500 ? 502 : res.status);
    }

    const reply = extractGeminiText(data);
    if (!reply) {
      return jsonResponse({ ok: false, error: 'Gemini 返回内容为空' }, 502);
    }

    return jsonResponse({ ok: true, reply, response: reply, model: GEMINI_MODEL });
  } catch (err) {
    return jsonResponse({ ok: false, error: `请求 Gemini 异常: ${err?.message || String(err)}` }, 502);
  }
}