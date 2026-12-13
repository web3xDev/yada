// Runs once when the Next.js server starts: says where the AI comes from.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  await import("./env");
  const { chatAvailable } = await import("./agent");
  const { liveUrl } = await import("./live");
  console.log("Yada: landing page /, app /app, agent API /api/agent");
  console.log(
    chatAvailable()
      ? "AI: Claude"
      : process.env.YADA_LIVE === "off"
        ? "AI: no ANTHROPIC_API_KEY and YADA_LIVE=off, using the simulated chat"
        : `AI: no ANTHROPIC_API_KEY here, so chat and wallet requests go to the live Yada (${liveUrl()}); simulated chat if it can't be reached`,
  );
  // Agents' payment channels: cash the latest vouchers before their deadlines.
  const { channelBackend, startClosing } = await import("./channel");
  if (await channelBackend().catch(() => null)) {
    startClosing();
    console.log("Agent channels: on (Yada cashes vouchers before each channel's deadline)");
  } else {
    console.log("Agent channels: off (needs MNEMONIC and a built blueprint); agents pay each request with x402");
  }
}
