const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const DEFAULT_SYSTEM_PROMPT =
  '你是 LexisLab（SeeFlow）的英语口语与语块教练。回答自然、清晰、实用，优先提供真实、礼貌的日常美式口语表达；若用户要求严格返回 JSON，则只输出合法 JSON，不附加多余解释或 Markdown 代码块。';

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
  if (!rawMessages.length) {
    return jsonResponse({ ok: false, error: '缺少 messages 参数' }, 400);
  }

  const systemParts = [];
  const contents = [];

  for (const m of rawMessages.slice(-12)) {
    const text = String(m?.content || '').trim();
    if (!text) continue;
    if (m.role === 'system') {
      systemParts.push(text);
    } else {
      contents.push({
        role: m.role === 'assistant' || m.role === 'model' ? 'model' : 'user',
        parts: [{ text }]
      });
    }
  }

  if (!contents.length) {
    return jsonResponse({ ok: false, error: '有效对话内容为空' }, 400);
  }

  const lastUserText = contents[contents.length - 1]?.parts?.[0]?.text || '';
  const expectsJson = /只返回\s*JSON|返回\s*JSON\s*对象/i.test(lastUserText);

  const payload = {
    systemInstruction: {
      parts: [{ text: systemParts.length ? systemParts.join('\n\n') : DEFAULT_SYSTEM_PROMPT }]
    },
    contents,
    generationConfig: {
      temperature: expectsJson ? 0.5 : 0.7,
      maxOutputTokens: 2048,
      ...(expectsJson ? { responseMimeType: 'application/json' } : {}),
      thinkingConfig: { thinkingLevel: 'MINIMAL' }
    }
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);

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

    const reply = extractGeminiText(data);
    if (!reply) {
      return jsonResponse({ ok: false, error: 'AI 未返回有效内容' }, 502);
    }

    return jsonResponse({
      ok: true,
      reply,
      model: GEMINI_MODEL
    });
  } catch (err) {
    const msg = err?.name === 'AbortError' ? '上游响应超时（20s）' : (err?.message || String(err));
    return jsonResponse({ ok: false, error: `AI 调用异常: ${msg}` }, 502);
  } finally {
    clearTimeout(timer);
  }
}
