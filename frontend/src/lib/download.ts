// Saving a file from the viewer: a blob or a URL, under a file name.

/**
 * Download `data` as `filename`. A Blob gets a temporary object URL, revoked after
 * `revokeAfter` ms; a string is used as the link's URL as it is (a data URL or a
 * server path). The link is put in the document for the click, since some
 * browsers ignore a click on a link that is not.
 */
export function saveFile(data: Blob | string, filename: string, revokeAfter = 10000) {
  const url = typeof data === 'string' ? data : URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (typeof data !== 'string') setTimeout(() => URL.revokeObjectURL(url), revokeAfter);
}
