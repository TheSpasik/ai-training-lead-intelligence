/**
 * KEYWORD MATCHING: Manage a bounded set of German search chips, suggestions and pending text for
 * discovery.
 */

import { X } from "lucide-react";
import { useId, useRef, useState } from "react";
import {
  collectSearchTerms,
  maxSearchTerms,
  suggestSearchTerms,
} from "./search-terms.js";

/**
 * KEYWORD MATCHING: Update selected and draft terms through the supplied callbacks, with keyboard
 * selection and pasted input support.
 */
export function SearchTermsAutocomplete({
  terms,
  draft,
  setTerms,
  setDraft,
  disabled,
}) {
  const id = useId();
  const input = useRef(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [error, setError] = useState("");
  const suggestions = suggestSearchTerms(draft, terms);
  const expanded = open && !disabled && suggestions.length > 0;

  function add(value, preserveOnError = false) {
    try {
      setTerms(collectSearchTerms(terms, value));
      setDraft("");
      setError("");
      setOpen(false);
      setActive(-1);
      input.current?.focus();
    } catch (failure) {
      setError(failure.message);
      if (preserveOnError) setDraft(value);
    }
  }

  function handleKey(event) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      setOpen(false);
      setActive(-1);
    } else if (
      ["ArrowDown", "ArrowUp"].includes(event.key) &&
      suggestions.length
    ) {
      event.preventDefault();
      setOpen(true);
      setActive((current) =>
        event.key === "ArrowDown"
          ? (current + 1) % suggestions.length
          : current <= 0
            ? suggestions.length - 1
            : current - 1,
      );
    } else if (event.key === "Enter" && draft.trim()) {
      event.preventDefault();
      add(expanded && suggestions[active] ? suggestions[active] : draft);
    } else if (event.key === "Backspace" && !draft && terms.length) {
      setTerms(terms.slice(0, -1));
      setError("");
    }
  }

  return (
    <div className="city-autocomplete terms-autocomplete">
      <div className="terms-label">
        <label htmlFor={id}>Suchbegriffe</label>
        <span id={id + "-count"}>
          {terms.length} von {maxSearchTerms}
        </span>
      </div>
      <div className="city-input">
        <input
          id={id}
          ref={input}
          role="combobox"
          autoComplete="off"
          disabled={disabled}
          value={draft}
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? id + "-options" : undefined}
          aria-activedescendant={
            expanded && active >= 0 ? id + "-" + active : undefined
          }
          aria-describedby={id + "-count" + (error ? " " + id + "-error" : "")}
          aria-invalid={Boolean(error)}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            setActive(-1);
          }}
          onKeyDown={handleKey}
          onChange={(event) => {
            const value = event.target.value;
            if (value.includes(",")) add(value, true);
            else {
              setDraft(value);
              setError("");
              setOpen(true);
              setActive(-1);
            }
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            if (!pasted.includes(",")) return;
            event.preventDefault();
            const { selectionStart, selectionEnd } = event.currentTarget;
            add(
              draft.slice(0, selectionStart) +
                pasted +
                draft.slice(selectionEnd),
              true,
            );
          }}
          placeholder="z. B. Digitalisierung, KI"
        />
        {expanded && (
          <ul
            id={id + "-options"}
            className="city-options"
            role="listbox"
            aria-label="Vorgeschlagene Suchbegriffe"
          >
            {suggestions.map((term, index) => (
              <li
                key={term}
                id={id + "-" + index}
                role="option"
                aria-selected={index === active}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => add(term)}
              >
                {term}
              </li>
            ))}
          </ul>
        )}
      </div>
      {terms.length > 0 && (
        <div className="term-tags">
          {terms.map((term) => (
            <button
              className="term-tag"
              key={term}
              type="button"
              disabled={disabled}
              aria-label={term + " entfernen"}
              onClick={() => {
                setTerms(terms.filter((item) => item !== term));
                setError("");
                input.current?.focus();
              }}
            >
              {term} <X size={14} aria-hidden="true" />
            </button>
          ))}
          <button
            className="clear-terms"
            type="button"
            disabled={disabled}
            onClick={() => {
              setTerms([]);
              setDraft("");
              setError("");
              input.current?.focus();
            }}
          >
            Alle leeren
          </button>
        </div>
      )}
      {error && (
        <small id={id + "-error"} className="terms-error" role="status">
          {error}
        </small>
      )}
    </div>
  );
}
