/** The one Obsidian function that the tested files use. Tests can answer requests via globalThis.fakeRequest. */
export async function requestUrl(options) {
  if (globalThis.fakeRequest) return globalThis.fakeRequest(options);
  const { url, method, contentType, body } = options;
  const res = await fetch(url, { method, body, headers: contentType ? { "Content-Type": contentType } : {} });
  const text = await res.text();
  return {
    status: res.status,
    text,
    get json() {
      return JSON.parse(text);
    },
  };
}
