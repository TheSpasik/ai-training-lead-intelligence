/**
 * DISCOVERY: Explain the product workflow, sourcing and technical qualification rules in the
 * dashboard.
 */

import { CircleHelp, X } from "lucide-react";
import { useEffect, useRef } from "react";

const faq = [
  [
    "Woher kommen die Firmendaten?",
    "Standardmäßig liefern WorkingStudentJobs, Nomado24 und Himalayas Stellenhinweise, Wikidata ergänzt Unternehmensdaten. Die Suche prüft auch offizielle Unternehmensseiten und berücksichtigt ein festgelegtes Limit pro Lauf. Der Ortsfilter bezieht sich auf den Ort der Stelle.",
  ],
  [
    "Wie grenze ich die Firmensuche ein?",
    "Ohne Ort und Suchbegriffe läuft die Suche deutschlandweit. Firmen pro Suche begrenzt die gespeicherten Ergebnisse auf 10, 25, 50 oder 100 Profile. Alle Status zeigt auch gespeicherte Ausschlüsse. Die Anrufliste enthält nur anrufbereite Firmen.",
  ],
  [
    "Was bedeuten Anrufstatus und Score?",
    "Anrufbereit setzt einen belegten Sitz in Deutschland, eine Mitarbeitendenzahl im konfigurierten Zielbereich, ein geeignetes Kerngeschäft mit Büro- oder Wissensarbeit, ein belegtes Geschäftstelefon und ein aktuelles Signal mit Opener-Hook voraus. Die Geschäftsführung ist eine freiwillige Zusatzangabe. Fehlen entscheidende Belege, steht Mensch prüft. Die Kontaktfreigabe wird gesondert geprüft.",
  ],
  [
    "Wie fließt die Mitarbeiterzahl in den Score ein?",
    "Kleine Firmen innerhalb der Zielgruppe erhalten den vollen Teilscore. Danach sinkt er mit steigender Mitarbeiterzahl. Bei gleichem Score haben Firmen unterhalb der bevorzugten Größe Vorrang. Unbekannte oder widersprüchliche Angaben bleiben zur Prüfung offen.",
  ],
  [
    "Woher kommen Stadt, Kontakte und Mitarbeiterzahlen?",
    "Die Recherche prüft Impressum, Kontaktseiten, Unternehmensprofile und Kennzahlen. GLEIF und Wikidata helfen beim Firmensitz. Öffentliche Arbeitgeberprofile und eindeutige Stellenangaben ergänzen die Mitarbeiterzahl. Stadt und Branchenzuordnung sind in der Firmenkarte mit Quelle verlinkt.",
  ],
  [
    "Wie kann ich gespeicherte Firmen ergänzen?",
    "Firmen aktualisieren recherchiert alle gespeicherten Unternehmen über alle Tabellenseiten. Über Angaben recherchieren kannst du eine einzelne Firma in ihrer Karte prüfen.",
  ],
  [
    "Wie kann ich Quellen und Stellen prüfen?",
    "Öffne einen Firmennamen für Quellen, beobachtete Angaben und Stellen. Wenn ein Arbeitnow-Profil zur selben Firma gehört, kannst du es dort über eine geprüfte Wikidata-ID zuordnen.",
  ],
  [
    "Was ist der Opener-Hook?",
    "Der Opener-Hook ist ein Satz für den Gesprächseinstieg. Er bezieht sich etwa auf eine nachweislich offene Stelle, eine interne Digitalinitiative oder einen belegten Weiterbildungsvorteil. Über die Quellenlinks kannst du den Anlass prüfen.",
  ],
  [
    "Wie funktioniert der Import nach Close?",
    "Suche und Recherche speichern Ergebnisse lokal. In Close importieren synchronisiert nach Bestätigung anrufbereite Live-Firmen mit der eingerichteten Testorganisation. Close CSV enthält alle Firmen der aktuellen Filter. Für Demodaten kannst du die CSV in eine Close-Testorganisation importieren.",
  ],
  [
    "Wie lösche ich gespeicherte Daten?",
    "Firma löschen entfernt den ausgewählten Firmendatensatz mit seinen lokalen Belegen. Datenbank leeren entfernt nach Bestätigung auch alle übrigen Firmen und Importläufe. In Close gespeicherte Leads verwaltest du dort.",
  ],
];

/**
 * DISCOVERY: Display common workflow questions with only the currently open answer expanded.
 */
export function FaqDialog({ onClose }) {
  const dialog = useRef(null);

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="detail faq-dialog"
      aria-labelledby="faq-title"
      onClose={onClose}
    >
      <div className="dialog-heading">
        <span className="notice-icon">
          <CircleHelp size={21} />
        </span>
        <h2 id="faq-title">Häufige Fragen</h2>
        <button
          className="icon-button"
          type="button"
          aria-label="FAQ schließen"
          onClick={() => dialog.current.close()}
        >
          <X size={19} />
        </button>
      </div>
      <div className="faq-list">
        {faq.map(([question, answer]) => (
          <details key={question} name="platform-faq">
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </dialog>
  );
}
