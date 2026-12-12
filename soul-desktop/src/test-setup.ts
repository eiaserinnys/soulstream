// The Korean assertions in the suite run with a Korean system language.
if (typeof window !== "undefined") {
  Object.defineProperty(window.navigator, "languages", { configurable: true, get: () => ["ko-KR"] });
}
