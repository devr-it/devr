/** Saves a blob to the user's machine under `filename` via a temporary link. */
export function downloadBlob(blob: Blob, filename: string) {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = Object.assign(document.createElement('a'), { href: objectUrl, download: filename });

  document.body.appendChild(anchor);

  try {
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(objectUrl);
  }
}
