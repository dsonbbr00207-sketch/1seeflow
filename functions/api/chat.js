export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const body = await request.json();
    const history = Array.isArray(body?.messages) ? body.messages.slice(-10) : [];

    const systemPrompt = `你是精通 Michael Lewis「语块教学法 (Lexical Approach)」的英语教练。
请严格只返回合法 JSON（不要多余 Markdown 或解释），按用户请求返回对应字段：
{
  "reply": "简明中文说明",
  "assembly": {
    "en": "完整地道英文句子或整段重构",
    "cn": "自然中文意译",
    "parts": [
      { "text": "积木片段或诊断标题", "cat": "01/02/03/04 或说明文字" }
    ]
  },
  "chunks": [
    {
      "chunk": "核心语块",
      "cat": "01/02/03/04",
      "zone": "spoken 或 written",
      "meaning": "自然中文释义",
      "examples": [{ "en": "地道例句", "cn": "中文翻译" }]
    }
  ]
}
如果用户消息中明确指定了其他 JSON 字段格式（如 Benchmark 出题或场景构筑），优先严格遵循用户消息指定的 JSON 结构。`;

    const aiRes = await env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
      messages: [
        { role: 'system', content: systemPrompt },
        ...history
      ],
      temperature: 0.4,
      max_tokens: 1100
    });

    const raw = aiRes?.response ?? aiRes;
    let parsed = { reply: '', assembly: null, chunks: [] };

    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      parsed = {
        reply: typeof raw.reply === 'string' ? raw.reply : '',
        assembly: raw.assembly || null,
        chunks: Array.isArray(raw.chunks) ? raw.chunks : []
      };
    } else {
      const rawText = String(raw || '').trim();
      parsed.reply = rawText;
      try {
        const m = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i) || rawText.match(/(\{[\s\S]*\})/);
        if (m) {
          const obj = JSON.parse(m[1]);
          if (obj && typeof obj === 'object') {
            parsed.reply = typeof obj.reply === 'string' ? obj.reply : rawText;
            parsed.assembly = obj.assembly || null;
            parsed.chunks = Array.isArray(obj.chunks) ? obj.chunks : [];
          }
        }
      } catch (_) {}
    }

    return Response.json({
      ok: true,
      reply: parsed.reply,
      assembly: parsed.assembly,
      chunks: parsed.chunks
    });
  } catch (err) {
    return Response.json({ ok: false, error: String(err?.message || err) }, { status: 500 });
  }
}
