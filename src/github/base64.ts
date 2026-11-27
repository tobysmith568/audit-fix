/** UTF-8 safe base64, using only Web-standard APIs (no Buffer on workerd). */

const chunkSize = 0x8000;

export const utf8ToBase64 = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let start = 0; start < bytes.length; start += chunkSize) {
    const chunk = bytes.subarray(start, start + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
};

/** Tolerates the line breaks GitHub inserts into base64 content. */
export const base64ToUtf8 = (base64: string): string => {
  const compact = base64.replace(/\s/g, "");
  const binary = atob(compact);
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};
