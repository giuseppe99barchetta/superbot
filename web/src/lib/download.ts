/** Save a Blob locally without sending it anywhere. */
export function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Save generated text locally without sending it back to the server. */
export const downloadText = (name: string, text: string) => downloadBlob(name, new Blob([text], { type: "text/markdown;charset=utf-8" }));
