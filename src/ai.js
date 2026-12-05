// The AI brain: keeps one conversation per WhatsApp user and asks the AI for replies.
// Provider is chosen with AI_PROVIDER=gemini (default) or AI_PROVIDER=claude.
const PROVIDER = (process.env.AI_PROVIDER || "gemini").toLowerCase();
const MAX_MESSAGES = Number(process.env.MAX_HISTORY_MESSAGES || 40);

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BASE_PROMPT =
  process.env.BOT_SYSTEM_PROMPT ||
  `You are a friendly, helpful assistant chatting with people on WhatsApp.
Keep replies short and conversational, like a real WhatsApp message: a few sentences, no long essays.
WhatsApp formatting only: *bold*, _italic_, ~strike~, \`\`\`code\`\`\`, and simple "-" lists. No markdown headings or tables.
Reply in the same language the user writes in (Hindi, Hinglish, English, etc.).
If you don't know something, say so honestly.`;

// Your business data: edit data/knowledge.md. It's re-read on every message, so edits apply instantly.
const KNOWLEDGE_FILE = fileURLToPath(new URL("../data/knowledge.md", import.meta.url));

function systemPrompt() {
  if (!existsSync(KNOWLEDGE_FILE)) return BASE_PROMPT;
  const knowledge = readFileSync(KNOWLEDGE_FILE, "utf8").trim();
  if (!knowledge) return BASE_PROMPT;
  return `${BASE_PROMPT}

You answer on behalf of the business described below. Use ONLY this information for facts about the business
(products, prices, timings, policies, contact details). Never invent prices, stock, offers or policies.
If the answer isn't in this information, say you'll check and that the owner will get back to them, and share the contact details if listed.
For general questions unrelated to the business, you may answer normally but keep it brief.

<business_info>
${knowledge}
</business_info>`;
}

const FALLBACK_TEXT = "Hmm, I'm not sure what to say. Could you rephrase?";
const REFUSAL_TEXT = "Sorry, I can't help with that one. Ask me something else? 🙂";

// userId -> array of messages (in memory; restart clears it)
const conversations = new Map();

export function resetConversation(userId) {
  conversations.delete(userId);
}

function trimToRecent(history, isUserTurn) {
  if (history.length <= MAX_MESSAGES) return history;
  let kept = history.slice(-Math.floor(MAX_MESSAGES / 2));
  while (kept.length && !isUserTurn(kept[0])) kept = kept.slice(1);
  return kept;
}

// ---------------- Gemini ----------------
let gemini;
async function geminiReply(history, userText) {
  if (!gemini) {
    const { GoogleGenAI } = await import("@google/genai");
    gemini = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  }
  history = trimToRecent(history, (m) => m.role === "user");
  history.push({ role: "user", parts: [{ text: userText }] });

  const response = await gemini.models.generateContent({
    model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    contents: history,
    config: { systemInstruction: systemPrompt() },
  });

  const text = (response.text || "").trim();
  if (!text) {
    history.pop(); // blocked or empty answer: don't keep the turn
    return { history, text: response.promptFeedback?.blockReason ? REFUSAL_TEXT : FALLBACK_TEXT };
  }
  history.push({ role: "model", parts: [{ text }] });
  return { history, text };
}

// ---------------- Claude ----------------
let claude;
async function claudeReply(history, userText) {
  if (!claude) {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    claude = new Anthropic(); // ANTHROPIC_API_KEY or an `ant auth login` profile
  }
  // Dropping old turns changes the conversation prefix, so strip thinking blocks
  // from the turns we keep (they would otherwise be rejected).
  const before = history.length;
  history = trimToRecent(history, (m) => m.role === "user");
  if (history.length !== before) {
    history = history.map((m) =>
      m.role === "assistant" && Array.isArray(m.content)
        ? { ...m, content: m.content.filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking") }
        : m,
    );
  }
  history.push({ role: "user", content: userText });

  const response = await claude.beta.messages.create({
    model: process.env.CLAUDE_MODEL || "claude-opus-5-5",
    max_tokens: 16000,
    system: [{ type: "text", text: systemPrompt(), cache_control: { type: "ephemeral" } }],
    messages: history,
    output_config: { effort: process.env.CLAUDE_EFFORT || "low" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });

  if (response.stop_reason === "refusal") {
    history.pop();
    return { history, text: REFUSAL_TEXT };
  }
  history.push({ role: "assistant", content: response.content }); // keep unchanged (append-only)
  const text = response.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  return { history, text: text || FALLBACK_TEXT };
}

export async function getReply(userId, userText) {
  const history = [...(conversations.get(userId) || [])];
  const result =
    PROVIDER === "claude"
      ? await claudeReply(history, userText)
      : await geminiReply(history, userText);
  conversations.set(userId, result.history);
  return result.text;
}
