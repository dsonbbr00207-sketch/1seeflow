export async function onRequestPost(context) {
  const { request, env } = context;
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  };

  try {
    const body = await request.json().catch(() => ({}));
    const text = String(body.text || '').trim();
    const to = String(body.to || 'zh-Hans').trim();

    if (!text) {
      return new Response(JSON.stringify({ ok: false, error: '缺少 text 参数' }), { status: 400, headers });
    }
    if (text.length > 500) {
      return new Response(JSON.stringify({ ok: false, error: '文本过长' }), { status: 400, headers });
    }

    const key = env.AZURE_TRANSLATOR_KEY;
    const region = env.AZURE_TRANSLATOR_REGION || 'eastasia';
    if (!key) {
      return new Response(JSON.stringify({ ok: false, error: '未配置 AZURE_TRANSLATOR_KEY' }), { status: 500, headers });
    }

    const url = `https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=en&to=${encodeURIComponent(to)}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);

    let resp;
    try {
      resp = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Ocp-Apim-Subscription-Key': key,
          'Ocp-Apim-Subscription-Region': region,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify([{ Text: text }])
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return new Response(
        JSON.stringify({ ok: false, error: `Azure Translator HTTP ${resp.status}: ${errText.slice(0, 120)}` }),
        { status: 502, headers }
      );
    }

    const data = await resp.json();
    const translation = data?.[0]?.translations?.[0]?.text || '';
    if (!translation) {
      return new Response(JSON.stringify({ ok: false, error: '未返回译文' }), { status: 502, headers });
    }

    return new Response(
      JSON.stringify({ ok: true, translation: String(translation).trim() }),
      { status: 200, headers }
    );
  } catch (err) {
    const isTimeout = err?.name === 'AbortError';
    return new Response(
      JSON.stringify({ ok: false, error: isTimeout ? '翻译超时（6s）' : (err?.message || '未知错误') }),
      { status: 502, headers }
    );
  }
}
