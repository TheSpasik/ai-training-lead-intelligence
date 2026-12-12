/**
 * LIVE PROGRESS: Show short-lived outcomes that do not need the full progress widget.
 */

import { AlertCircle, CheckCircle2, FlaskConical, X } from "lucide-react";
import { useEffect, useRef } from "react";

/**
 * LIVE PROGRESS: Show the supplied result in a native modal and close it after five seconds.
 * Clear the timer when the notice changes.
 */
export function NoticeDialog({ notice, onClose }) {
  const dialog = useRef(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element.open) element.showModal();
    const timer = window.setTimeout(() => element.close(), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const Icon = notice.error ? AlertCircle : CheckCircle2;
  return (
    <dialog
      ref={dialog}
      className={`detail notice-dialog ${notice.error ? "notice-error" : ""}`}
      aria-labelledby="notice-title"
      aria-describedby="notice-text"
      onClose={onClose}
    >
      <div className="dialog-heading">
        <span className="notice-icon">
          <Icon size={21} />
        </span>
        <h2 id="notice-title">{notice.title}</h2>
        <button
          className="icon-button"
          type="button"
          aria-label="Meldung schließen"
          onClick={() => dialog.current.close()}
        >
          <X size={19} />
        </button>
      </div>
      <p id="notice-text">{notice.text}</p>
      {notice.demo && (
        <p className="notice-demo">
          <FlaskConical size={17} />
          <span>
            Alle Angaben sind fiktiv. Demoprofile bleiben im Dashboard.
          </span>
        </p>
      )}
    </dialog>
  );
}
