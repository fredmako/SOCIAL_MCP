import { chromium } from "playwright";
import { validateRemoteUrl } from "./security.js";

export async function readPage(rawUrl: string, maxCharacters = 8000): Promise<{ url: string; title: string; text: string }> {
  await validateRemoteUrl(rawUrl);
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const context = await browser.newContext({ javaScriptEnabled: true, serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(15000);
    page.setDefaultTimeout(10000);
    await page.route("**/*", async (route) => {
      try {
        await validateRemoteUrl(route.request().url());
        await route.continue();
      } catch {
        await route.abort("blockedbyclient");
      }
    });
    await page.goto(rawUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    const title = await page.title();
    const text = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
    return { url: page.url(), title, text: text.slice(0, maxCharacters) };
  } finally {
    await browser.close();
  }
}
