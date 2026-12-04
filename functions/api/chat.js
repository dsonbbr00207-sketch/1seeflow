export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const body = await request.json();
    const history = Array.isArray(body?.messages) ? body.messages.slice(-10) : [];

    const systemPrompt = `你是 LexisLab 的英语语块教练。用户会用中文问某个场景/概念用英文怎么说，或继续追问。
请严格只返回合法 JSON（不要多余解释），格式如下：
{
  "reply": "简明中文说明（区分口语/正式场景差异）",
  "chunks": [
    {
      "chunk": "地道英文语块",
      "zone": "spoken 或 written",
      "meaning": "自然中文释义与适用场景",
      "examples": [
        { "en": "地道英文例句", "cn": "自然中文翻译" }
      ]
    }
  ]
}
如果是纯追问且不需要新词卡，chunks 可返回空数组 []。`;

    const aiRes = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
      messages: [
        { role: 'system', content: systemPrompt },
        ...history
      ],
      temperature: 0.4,
      max_tokens: 900
    });

    const rawText = String(aiRes?.response || '').trim();
    let parsed = { reply: rawText, chunks: [] };
    try {
      const m = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i) || rawText.match(/(\{[\s\S]*\})/);
      if (m) parsed = JSON.parse(m[1]);
    } catch (_) {}

    return Response.json({
      ok: true,
      reply: parsed.reply || rawText,
      chunks: Array.isArray(parsed.chunks) ? parsed.chunks : []
    });
  } catch (err) {
    return Response.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
  }
}
