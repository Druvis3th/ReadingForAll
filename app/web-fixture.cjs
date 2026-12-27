const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { chromium } = require("playwright-core");

const python = process.env.ISM_TEST_PYTHON || "python";

async function runWeb(test, legacyDb, {benchmark=false}={}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ism-check-"));
  let proc, closed, browser;
  try {
    if (legacyDb) {
      fs.mkdirSync(path.join(dir, "data"));
      fs.copyFileSync(legacyDb, path.join(dir, "data", "ismism.db"));
    }
    if (benchmark)
      fs.writeFileSync(path.join(dir,"data","schedule.json"),JSON.stringify({enabled:false, backup:false}));
    const started = performance.now();
    proc = spawn(python, [path.join(__dirname, "server.py")], {
      env: { ...process.env, ISM_PORT: "0", ISM_HOME: dir },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    closed = new Promise(resolve => proc.once("close", resolve));
    let log = "";
    proc.stderr.on("data", chunk => { log = (log + chunk).slice(-4096); });
    const lines = createInterface({ input: proc.stdout });
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Server startup timeout " + log)), 30000);
      proc.once("error", reject);
      closed.then(code => {
        clearTimeout(timer);
        reject(Error("Server exited " + code + " " + log));
      });
      lines.on("line", line => {
        if (/^http:\/\/127\.0\.0\.1:\d+$/.test(line)) {
          clearTimeout(timer);
          resolve(line);
        }
      });
    });
    const executablePath = process.env.CHROME_PATH || [
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find(file => fs.existsSync(file));
    browser = await chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
    await test(browser, base, dir, proc.pid, started);
  } finally {
    await browser?.close().catch(() => {});
    if (proc?.pid && proc.exitCode === null) proc.kill();
    await closed;
    if (path.dirname(dir) !== path.resolve(os.tmpdir()) || !path.basename(dir).startsWith("ism-check-"))
      throw Error("Unexpected test path");
    await fs.promises.rm(dir, { recursive:true, force:true, maxRetries:5, retryDelay:200 });
  }
}
module.exports = { runWeb, python };
