export const openInBrowser = (url: string): void => {
  const opener =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];
  try {
    Bun.spawn(opener, { stdio: ["ignore", "ignore", "ignore"] }).unref();
  } catch {
    // With no browser to open, the address printed alongside is enough.
  }
};
