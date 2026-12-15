export async function onRequestPost(context) {
  const { request, env } = context;
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  };

  try {
    const body = await request.json().catch(() => ({}));
    const text = String(body.text || '').trim();
    if (!text) {
      return new Response(JSON.stringify({ ok: false, error: '缺少 text 参数' }), { status: 400, headers });
    }
    if (text.length > 500) {
      return new Response(JSON.stringify({ ok: false, error: '文本过长' }), { status: 400, headers });
    }

    const apiKey = env.GEMINI_API_KEY;
    if (!apiKey) {
      return new Response(JSON.stringify({ ok: false, error: '未配置 GEMINI_API_KEY' }), { status: 500, headers });
    }

    const model = 'gemini-3.5-flash-lite';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    let resp;
    try {
      resp = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `将下面美式英语自然意译为地道中文（注意习语和固定搭配，不要字面直译），只输出中文译文：\n${text}`
                }
              ]
            }
          ],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 120,
            thinkingConfig: { thinkingLevel: 'MINIMAL' }
          }
        })
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return new Response(
        JSON.stringify({ ok: false, error: `翻译异常 HTTP ${resp.status}: ${errText.slice(0, 100)}` }),
        { status: 502, headers }
      );
    }

    const data = await resp.json();
    const translation = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
    if (!translation) {
      return new Response(JSON.stringify({ ok: false, error: '未返回译文' }), { status: 502, headers });
    }

    return new Response(
      JSON.stringify({ ok: true, translation, engine: 'gemini-lite' }),
      { status: 200, headers }
    );
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return new Response(
      JSON.stringify({ ok: false, error: isTimeout ? '翻译超时（8s）' : (err?.message || '翻译异常') }),
      { status: 502, headers }
    );
  }
}
