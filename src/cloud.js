// Cloud start (Render etc.): runs the server and the WhatsApp bot in one service,
// restarts either one if it stops, and pings the public URL so a free plan doesn't fall asleep.
import { spawn } from "node:child_process";

const PORT = process.env.PORT || 3000;
const env = { ...process.env, PORT, API_URL: `http://127.0.0.1:${PORT}`, QR_PORT: process.env.QR_PORT || "3001", QR_HOST: "127.0.0.1" }; // QR page stays private; /whatsapp-qr shows it

function run(name, file, delay = 0) {
  setTimeout(() => {
    console.log(`[cloud] starting ${name}`);
    const child = spawn(process.execPath, [file], { env, stdio: "inherit" });
    child.on("exit", (code) => {
      console.log(`[cloud] ${name} stopped (exit ${code}), restarting in 3 s`);
      run(name, file, 3000);
    });
  }, delay);
}

run("server", "src/server.js");
if (process.env.WHATSAPP_BOT !== "off") run("whatsapp", "src/wa-qr.js", 4000);

// Render's free plan sleeps after 15 minutes without visits; a visit every 10 minutes keeps it awake.
const PUBLIC_URL = process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL;
if (PUBLIC_URL) {
  setInterval(() => {
    fetch(PUBLIC_URL).then((r) => console.log(`[cloud] keep-awake ping: ${r.status}`)).catch((e) => console.log(`[cloud] keep-awake ping failed: ${e.message}`));
  }, 10 * 60 * 1000);
}
