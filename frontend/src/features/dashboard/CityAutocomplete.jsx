/**
 * REGIONAL SEARCH: Support keyboard-friendly city suggestions based on the backend's German
 * municipality catalogue.
 */

import { X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { searchMunicipalities } from "../../lib/api.js";

/**
 * CACHE: Reuse suggestions for a recently requested search term during the browser session.
 */
const recent = new Map();

/**
 * REGIONAL SEARCH: Keep typed text separate from the selected official municipality. Report a
 * chosen location to the dashboard.
 */
export function CityAutocomplete({ value, selected, onChange }) {
  const id = useId();
  const input = useRef(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [result, setResult] = useState(null);
  const query = value.trim();
  const rows = result?.query === query ? result.rows : [];
  const expanded = open && !selected && rows.length > 0;

  // REGIONAL SEARCH: Cancel stale suggestion requests so slower results cannot overwrite the
  // active city search.
  useEffect(() => {
    if (!open || selected || query.length < 2) return;
    const cached = recent.get(query.toLocaleLowerCase("de"));
    if (cached) {
      setResult({ query, rows: cached });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const rows = await searchMunicipalities(query, controller.signal);
        if (controller.signal.aborted) return;
        if (recent.size >= 64) recent.delete(recent.keys().next().value);
        recent.set(query.toLocaleLowerCase("de"), rows);
        setResult({ query, rows });
      } catch {
        if (!controller.signal.aborted)
          setResult({ query, rows: [], unavailable: true });
      }
    }, 170);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, selected]);

  function choose(city) {
    onChange(city.name, city);
    setOpen(false);
    setActive(-1);
  }

  function handleKey(event) {
    if (event.key === "Escape") {
      setOpen(false);
      setActive(-1);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (selected || !rows.length) return;
      event.preventDefault();
      setOpen(true);
      setActive((current) =>
        event.key === "ArrowDown"
          ? (current + 1) % rows.length
          : current <= 0
            ? rows.length - 1
            : current - 1,
      );
    } else if (event.key === "Enter" && expanded && rows[active]) {
      event.preventDefault();
      choose(rows[active]);
    }
  }

  return (
    <div className="city-autocomplete">
      <label htmlFor={id}>Ort der Stelle</label>
      <div className="city-input">
        <input
          id={id}
          ref={input}
          value={value}
          maxLength={80}
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? id + "-list" : undefined}
          aria-activedescendant={
            expanded && rows[active] ? id + "-" + rows[active].id : undefined
          }
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            setActive(-1);
          }}
          onKeyDown={handleKey}
          onChange={(event) => {
            onChange(event.target.value, null);
            setOpen(true);
            setActive(-1);
          }}
          placeholder="Deutschlandweit"
        />
        {value && (
          <button
            className="city-clear"
            type="button"
            aria-label="Ort leeren"
            onClick={() => {
              onChange("", null);
              setActive(-1);
              input.current?.focus();
            }}
          >
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      {expanded && (
        <ul
          id={id + "-list"}
          className="city-options"
          role="listbox"
          aria-label="Deutsche Gemeinden"
        >
          {rows.map((city, index) => (
            <li
              key={city.id}
              id={id + "-" + city.id}
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(city)}
            >
              <strong>{city.name}</strong>
              <small>
                {[city.district, city.state].filter(Boolean).join(" · ")}
              </small>
            </li>
          ))}
        </ul>
      )}
      {open && !selected && result?.query === query && result.unavailable && (
        <span className="city-options city-message" role="status">
          Vorschläge nicht verfügbar. Freie Eingabe möglich.
        </span>
      )}
    </div>
  );
}
