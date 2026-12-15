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

    // 1. 优先走 Cloudflare 内置翻译模型（0.3-0.6s，零外部账号）
    if (env.AI) {
      try {
        const aiRes = await env.AI.run('@cf/meta/m2m100-1.2b', {
          text,
          source_lang: 'english',
          target_lang: 'chinese'
        });
        const tr = String(aiRes?.translated_text || '').trim();
        if (tr) {
          return new Response(JSON.stringify({ ok: true, translation: tr, engine: 'cf-m2m100' }), {
            status: 200,
            headers
          });
        }
      } catch (e) {
        // 额度用完或超时时自动走下方 Gemini 兜底
      }
    }

    // 2. 自动兜底：使用已配置的 GEMINI_API_KEY 极简直译
    if (env.GEMINI_API_KEY) {
      const model = 'gemini-3.5-flash-lite';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      try {
        const resp = await fetch(url, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: `把下面英文直接翻译成自然中文，只输出译文：\n${text}` }] }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 120,
              thinkingConfig: { thinkingLevel: 'MINIMAL' }
            }
          })
        });
        if (resp.ok) {
          const data = await resp.json();
          const tr = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
          if (tr) {
            return new Response(JSON.stringify({ ok: true, translation: tr, engine: 'gemini-lite' }), {
              status: 200,
              headers
            });
          }
        }
      } finally {
        clearTimeout(timeoutId);
      }
    }

    return new Response(JSON.stringify({ ok: false, error: '未绑定 AI 且未配置 GEMINI_API_KEY' }), {
      status: 500,
      headers
    });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: err?.message || '翻译异常' }), {
      status: 502,
      headers
    });
  }
}
