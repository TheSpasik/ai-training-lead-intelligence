/**
 * DISCOVERY: Provide the small dashboard help entry point and access to the FAQ.
 */

import { CircleHelp, MessageCircle, X } from "lucide-react";
import { useRef, useState } from "react";

/**
 * DISCOVERY: Toggle the help panel and restore keyboard focus to the launcher when it closes.
 */
export function HelpWidget({ onFaq }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);

  function dismiss() {
    setOpen(false);
    trigger.current.focus();
  }

  return (
    <aside
      className="help-widget"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") dismiss();
      }}
    >
      <button
        ref={trigger}
        className="help-toggle"
        type="button"
        aria-label="Hilfe zur Plattform"
        aria-expanded={open}
        aria-controls="platform-help"
        onClick={() => setOpen(!open)}
      >
        <CircleHelp size={25} />
      </button>
      <section
        id="platform-help"
        className="help-panel"
        aria-labelledby="help-title"
        hidden={!open}
      >
        <div className="dialog-heading">
          <span className="notice-icon">
            <MessageCircle size={18} />
          </span>
          <h2 id="help-title">Hilfe zur Plattform</h2>
          <button
            className="icon-button"
            type="button"
            aria-label="Hilfe schließen"
            onClick={dismiss}
          >
            <X size={18} />
          </button>
        </div>
        <p>Die Chatbot-Integration wird in Zukunft hinzugefügt.</p>
        <button
          className="outline"
          type="button"
          onClick={() => {
            dismiss();
            onFaq();
          }}
        >
          FAQ öffnen
        </button>
      </section>
    </aside>
  );
}
