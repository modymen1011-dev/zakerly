// Zakerly AI endpoint: POST /api/ask
// Body: { messages: [{role:"user"|"assistant", content:string}], images?: [{media_type, data(base64)}] }
// Streams Claude's answer back as plain text. If something fails mid-way, the stream ends
// with "\u0000ERR:<code>" so the page can show a clear message.
import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment

const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
const EFFORT = process.env.CLAUDE_EFFORT || "medium"; // low | medium | high
const ACCESS_CODE = (process.env.ACCESS_CODE || "").trim();
const RATE_PER_MIN = Number(process.env.RATE_PER_MIN || 8);
// Server-side refusal fallback exists on these model families only.
const FALLBACK_OK = /^claude-(opus-5|sonnet-5-5|fable-5)/.test(MODEL);

const SYSTEM = `You are the study assistant inside "Zakerly" (ذاكرلي), an education app for students in Egyptian language schools (primary, preparatory and secondary).
Only help with school study: explaining lessons, solving and checking homework step by step, summaries, quizzes and revision. If asked for anything unrelated to studying, or anything unsafe or inappropriate for a school student, politely decline and steer back to studying.
Follow the language and format instructions the app sends in the first user message.`;

const MAX_TURNS = 30;
const MAX_CHARS = 60000;
const MAX_IMAGES = 2;
const MAX_IMAGE_B64 = 3_000_000; // about 2.2 MB per image
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

// Best-effort per-IP limit (each server instance keeps its own count).
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > RATE_PER_MIN;
}

const reply = (obj, status) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

function buildMessages(body) {
  const raw = Array.isArray(body?.messages) ? body.messages.slice(-MAX_TURNS) : null;
  if (!raw || !raw.length) return null;
  let total = 0;
  const merged = [];
  for (const m of raw) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string") return null;
    const text = m.content.trim();
    if (!text) continue;
    total += text.length;
    if (total > MAX_CHARS) return null;
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.text += "\n\n" + text;
    else merged.push({ role: m.role, text });
  }
  while (merged.length && merged[0].role !== "user") merged.shift();
  if (!merged.length || merged[merged.length - 1].role !== "user") return null;

  const images = Array.isArray(body.images) ? body.images.slice(0, MAX_IMAGES) : [];
  for (const img of images) {
    if (!img || !IMAGE_TYPES.has(img.media_type) || typeof img.data !== "string" || img.data.length > MAX_IMAGE_B64) return null;
  }

  return merged.map((m, i) => {
    if (i === merged.length - 1 && images.length) {
      return {
        role: "user",
        content: [
          ...images.map((img) => ({ type: "image", source: { type: "base64", media_type: img.media_type, data: img.data } })),
          { type: "text", text: m.text },
        ],
      };
    }
    return { role: m.role, content: m.text };
  });
}

export async function POST(request) {
  if (ACCESS_CODE && (request.headers.get("x-access-code") || "").trim() !== ACCESS_CODE) {
    return reply({ error: "access" }, 401);
  }
  const ip = (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  if (tooMany(ip)) return reply({ error: "rate_limited" }, 429);

  let body;
  try {
    body = await request.json();
  } catch {
    return reply({ error: "invalid_request" }, 400);
  }
  const messages = buildMessages(body);
  if (!messages) return reply({ error: "invalid_request" }, 400);

  const params = {
    model: MODEL,
    max_tokens: 8000,
    system: SYSTEM,
    output_config: { effort: EFFORT },
    messages,
  };

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (s) => controller.enqueue(encoder.encode(s));
      try {
        const s = FALLBACK_OK
          ? client.beta.messages.stream(
              { ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" },
              { signal: request.signal },
            )
          : client.messages.stream(params, { signal: request.signal });

        for await (const event of s) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") send(event.delta.text);
        }
        const final = await s.finalMessage();
        if (final.stop_reason === "refusal") send("\u0000ERR:refused");
        else if (final.stop_reason === "max_tokens") send("\u0000ERR:truncated");
      } catch (err) {
        if (request.signal?.aborted) return;
        let code = "upstream_error";
        if (err instanceof Anthropic.RateLimitError) code = "rate_limited";
        else if (err instanceof Anthropic.AuthenticationError) code = "server_config";
        else if (err instanceof Anthropic.BadRequestError) code = "invalid_request";
        console.error("Claude request failed:", err?.status, err?.message);
        send("\u0000ERR:" + code);
      } finally {
        try { controller.close(); } catch {}
      }
    },
  });

  return new Response(stream, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}
