import { useState } from "react";
import { desktopLive, copyDesktopCaseContext } from "../../platform/runtime.js";
import { Copy } from "lucide-react";
import { copyCaseUpdateContext } from "../../export/caseUpdateContext.js";

export default function CopyCaseUpdateContextButton({ caseItem }) {
  const [copying, setCopying] = useState(false);
  const [feedback, setFeedback] = useState("");

  async function handleCopy() {
    setCopying(true);
    setFeedback("");
    try {
      const context = desktopLive ? await copyDesktopCaseContext(caseItem) : await copyCaseUpdateContext(caseItem, navigator.clipboard);
      setFeedback(`Revision ${context.baseRevision} copied. Paste into your AI chat.`);
    } catch (error) {
      setFeedback(error?.message || "Could not copy case update context. Try again.");
    } finally {
      setCopying(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={handleCopy}
        disabled={copying}
        title="Copies the current case revision, record IDs and links for reviewed AI updates. No attachments or full record text."
        className="flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700 transition-colors hover:border-lime-300 hover:bg-lime-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-lime-500 focus-visible:ring-offset-1 disabled:opacity-50"
      >
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
        {copying ? "Copying…" : "Copy Case Update Context"}
      </button>
      {feedback && <span role="status" className="text-xs text-neutral-500">{feedback}</span>}
    </div>
  );
}
