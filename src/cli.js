// Chat with the bot in your terminal: same AI brain, no WhatsApp setup needed.
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { getReply, resetConversation } from "./ai.js";

const rl = readline.createInterface({ input, output });
const USER = "terminal-user";
console.log("WhatsApp AI bot: local test mode. Type /reset to clear, /exit to quit.\n");

while (true) {
  const text = (await rl.question("You: ")).trim();
  if (!text) continue;
  if (text === "/exit") break;
  if (text === "/reset") {
    resetConversation(USER);
    console.log("Bot: Conversation cleared.\n");
    continue;
  }
  try {
    console.log(`Bot: ${await getReply(USER, text)}\n`);
  } catch (err) {
    console.error(`Error: ${err.message}\n`);
  }
}
rl.close();
