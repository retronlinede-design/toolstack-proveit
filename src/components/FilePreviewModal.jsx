import { desktopPilot, desktopReadOnly } from "../platform/runtime.js";
import { X, Download, FileText } from "lucide-react";
import { useEffect, useMemo } from "react";
import {
  getPreviewMimeType,
  isAllowedPreviewImageMimeType,
} from "../lib/fileSecurity.js";

export default function FilePreviewModal({ file, onClose, imageCache = {} }) {
  const url = useMemo(() => {
    if (!file) return null;

    const imageId = file.storage?.imageId;
    const cached = imageId ? imageCache[imageId] : null;

    if (desktopReadOnly) return cached?.verified===true ? cached.dataUrl||null : null;
    if (cached?.dataUrl) return cached.dataUrl;
    if (file.dataUrl) return file.dataUrl;
    if (file.backupDataUrl) return file.backupDataUrl;
    if (file.file) return URL.createObjectURL(file.file);
    return null;
  }, [file, imageCache]);

  const type = file?.type || file?.mimeType || "";
  const name = file?.name || file?.fileName || "file";
  const previewType = getPreviewMimeType(url, type);
  const isImage = isAllowedPreviewImageMimeType(previewType);
  const isPDF = !desktopPilot && previewType === "application/pdf";
  const original = file?.storage?.imageId ? imageCache[file.storage.imageId] : null;
  const textOriginal = desktopPilot && original?.verified === true && /^data:(text\/plain|application\/octet-stream);base64,/.test(url || "")
    ? new TextDecoder().decode(Uint8Array.from(atob(url.split(",")[1]), c => c.charCodeAt(0))) : null;

  useEffect(() => {
    return () => {
      if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
    };
  }, [url]);

  if (!file) return null;

  const handleDownload = () => {
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm" onClick={onClose}>
      <button
        onClick={onClose}
        className="absolute right-6 top-6 z-10 rounded-full bg-white/10 p-2 text-white hover:bg-white/20 transition-colors"
      >
        <X className="h-6 w-6" />
      </button>

      <div className="flex h-full w-full max-w-5xl flex-col items-center justify-center gap-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex-1 w-full flex items-center justify-center overflow-hidden">
          {isImage && url && (!desktopPilot || original?.verified === true) && (
            <img src={url} alt={name} className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />
          )}
          {isPDF && url && (
            <iframe src={url} className="h-full w-full rounded-lg bg-white shadow-2xl" title={name} />
          )}
          {textOriginal !== null && <div className="w-full overflow-auto rounded-xl bg-slate-950 p-6 text-slate-100"><p className="font-semibold text-teal-300">Original checksum verified</p><pre className="my-4 whitespace-pre-wrap">{textOriginal}</pre><p className="break-all text-xs">SHA-256: {original.sha256}</p></div>}
          {textOriginal === null && ((!isImage && !isPDF) || !url) ? (
            <div className="flex flex-col items-center gap-4 rounded-3xl bg-white p-12 text-center shadow-2xl">
              <div className="rounded-full bg-neutral-100 p-6">
                <FileText className="h-12 w-12 text-neutral-400" />
              </div>
              <div>
                <h3 className="text-xl font-bold text-neutral-800">{name}</h3>
                <p className="text-sm text-neutral-500">{desktopPilot && original?.verified ? "Original stored intact. Full document preview is not enabled in this session." : "Preview not available for this file type"}</p>
              </div>
            </div>
          ) : null}
        </div>

        <div className="flex w-full items-center justify-between rounded-2xl bg-white/10 px-6 py-4 text-white backdrop-blur-md">
          <div className="truncate pr-4">
            <div className="text-sm font-semibold">{name}</div>
            <div className="text-xs opacity-70">{previewType || type}</div>
            {desktopPilot && original?.verified === true && <div className="mt-1 whitespace-normal break-all text-xs text-teal-300">Original checksum verified · SHA-256: {original.sha256}</div>}
          </div>
          <button
            onClick={handleDownload}
            disabled={desktopPilot}
            className="flex items-center gap-2 rounded-xl bg-white px-4 py-2 text-sm font-bold text-neutral-900 transition-transform hover:scale-105 active:scale-95"
          >
            <Download className="h-4 w-4" />
            Download
          </button>
        </div>
      </div>
    </div>
  );
}
