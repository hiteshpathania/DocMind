export const formatRelativeTime = (isoString: string | undefined): string => {
  if (!isoString) return "Never";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;

  const diffSeconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSeconds < 60) return "Just now";
  if (diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)} min ago`;
  if (diffSeconds < 86400) return `${Math.floor(diffSeconds / 3600)} hr ago`;
  return `${Math.floor(diffSeconds / 86400)} days ago`;
};

export const getReadableFolderPathFallback = (uriOrPath: string): string => {
  try {
    const decoded = decodeURIComponent(uriOrPath);
    const treeMatch = decoded.match(/\/tree\/([^/]+)$/);
    if (treeMatch) return treeMatch[1];
    const docMatch = decoded.match(/\/document\/(.+)$/);
    if (docMatch) return docMatch[1];
    return decoded;
  } catch {
    return uriOrPath;
  }
};
