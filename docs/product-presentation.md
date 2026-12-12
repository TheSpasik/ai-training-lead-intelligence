# AI Training Lead Intelligence

**Von öffentlichen Unternehmenssignalen zur qualifizierten B2B-Anrufliste.**

## Die Ausgangslage

Unternehmensdaten liegen in Registern, auf Websites und in Stellenanzeigen. Für einen Gesprächseinstieg braucht das Vertriebsteam einen konkreten Anlass, belastbare Belege und eine erreichbare Zentrale.

## Die Lösung auf einen Blick

```mermaid
flowchart LR
    A["Unternehmen und Signale finden"] --> B["Quellen und Identität prüfen"]
    B --> C["Passung und Anlass bewerten"]
    C --> D["Gespräch vorbereiten"]
    classDef recherche fill:#e6f0fb,stroke:#426b97,color:#142b45
    classDef bereit fill:#d8f3e7,stroke:#29745e,color:#0c392e
    class A,B,C recherche
    class D bereit
```

## Wie funktioniert die Firmensuche?

```mermaid
flowchart LR
    A["Quellen abfragen"] --> B["Kandidaten zusammenführen"]
    B --> C["Vorauswahl und Priorisierung"]
    C --> D["Offizielle Belege recherchieren"]
    D --> E["Kanonische Profile speichern"]
    classDef quelle fill:#edf1f7,stroke:#5d7189,color:#1a293b
    classDef recherche fill:#e6f0fb,stroke:#426b97,color:#142b45
    classDef belegt fill:#d8f3e7,stroke:#29745e,color:#0c392e
    class A quelle
    class B,C,D recherche
    class E belegt
```

Die Auswahl im Dashboard begrenzt die gespeicherte Ergebnisliste auf bis zu 100 Firmen. Die Zahl der gefundenen Kandidaten hängt von Quellen und Filtern ab. Mehrere Treffer können dieselbe Firma beschreiben.

## Technischer Aufbau

```mermaid
flowchart LR
    UI["React-Dashboard"] --> API["Express-API"]
    S["Öffentliche Quellen"] --> R["Recherche und Belegprüfung"]
    API --> R
    K["Exa und lokales Ollama<br/>optional"] --> R
    R --> D[("SQLite")]
    D --> B["Score, Status und Begründung"]
    B --> API
    UI --> C["CSV"]
    API --> T["Close-Testorganisation"]
    classDef anwendung fill:#e6f0fb,stroke:#426b97,color:#142b45
    classDef quelle fill:#edf1f7,stroke:#5d7189,color:#1a293b
    classDef ki fill:#eeebfa,stroke:#6f5a9a,color:#32224e
    classDef speicher fill:#fff0d4,stroke:#8a621b,color:#4b320c
    classDef ausgabe fill:#d8f3e7,stroke:#29745e,color:#0c392e
    class UI,API,R,B anwendung
    class S quelle
    class K ki
    class D speicher
    class C,T ausgabe
```

## Woher kommen die Informationen?

| Quelle | Beitrag |
| --- | --- |
| Wikidata über SPARQL | Firmenstammdaten und strukturierte Anhaltspunkte |
| Firmenwebsite, Impressum und Karriereseite | Kerngeschäft, geschäftliche Kontakte, Stellen und interne Vorhaben |
| Optionale Stellenbörsen und öffentliche Stellen-APIs | Signale für Neueinstellungen und gesuchte Kompetenzen |
| GLEIF und optional OpenRegister | Ergänzende Belege zur Rechtseinheit und Unternehmensgröße |
| Optional Exa und lokales Ollama | Gezielte Suche und Extraktionsvorschläge, die anhand ihrer Quellen geprüft werden |

## Zielgruppenprofil

Die Demo-Policy sucht Firmen mit Sitz in Deutschland, **5–249 Mitarbeitenden**, einem geeigneten Kerngeschäft und belegter Büro- oder Wissensarbeit. Bestätigte IT-Kerngeschäfte, Konzernzugehörigkeit und inaktive Rechtseinheiten können zur Aussortierung führen. Stadt, Suchbegriffe und Suchmerkmale lassen sich im Dashboard auswählen. Größen- und Branchenregeln stehen in der [Konfiguration](../backend/app/config/lead-rules.js).

## Wie werden Unternehmen bewertet?

| Dimension | Maximal |
| --- | ---: |
| Belegte Unternehmensgröße | 15 |
| Relevanz des Digitalisierungs- oder KI-Signals | 45 |
| Ergänzende Belege | 15 |
| Weiterbildungssignal | 15 |
| Aktualität der Veröffentlichung | 10 |
| **Gesamt** | **100** |

Die Größe erhält bis einschließlich 100 Mitarbeitenden die volle Punktzahl. Bis 249 sinkt der Beitrag. Unter 100 Mitarbeitende geben bei gleichem Score den Ausschlag. Jede Dimension zeigt ihre Begründung und verfügbare Quellen.

## Relevante Kaufsignale

| Signal | Fiktives Beispiel |
| --- | --- |
| KI oder Automatisierung | Taktfarn sucht Unterstützung für KI in der internen Fertigungsplanung. |
| Digitales internes Vorhaben | Kieselkompass schreibt eine Stelle für Prozessautomatisierung in der Disposition aus. |
| Weiterbildung im Unternehmen | Ein Arbeitgeber beschreibt ein konkretes Weiterbildungsbudget auf seiner Karriereseite. |

Aus dem aktuellen, zugeordneten Beleg entsteht ein Gesprächseinstieg. Beispiel aus der Demo: „Ich rufe wegen Ihrer Ausschreibung zur internen Fertigungsplanung an und wollte fragen, ob eine praxisnahe KI-Weiterbildung für Ihr Team interessant wäre.“

## Wie entsteht der Anrufstatus?

```mermaid
flowchart TD
    A["Profil und Belege"] --> B{"Ausschluss belegt?"}
    B -->|Ja| X["Aussortiert"]
    B -->|Nein| C{"Zielgruppe, Signal, Geschäftstelefon und Identität belegt?"}
    C -->|Offen oder widersprüchlich| M["Mensch prüft"]
    C -->|Belegt| R["Anrufbereit"]
    R --> P["Kontaktfreigabe gesondert prüfen"]
    classDef recherche fill:#e6f0fb,stroke:#426b97,color:#142b45
    classDef pruefung fill:#fff0d4,stroke:#8a621b,color:#4b320c
    classDef bereit fill:#d8f3e7,stroke:#29745e,color:#0c392e
    classDef ausgeschlossen fill:#fae6e5,stroke:#a24a44,color:#552522
    class A,B,C recherche
    class M,P pruefung
    class R bereit
    class X ausgeschlossen
```

Die Geschäftsführung ist eine Zusatzangabe. Der Score steht neben dem Anrufstatus und zeigt die Stärke der bewerteten Signale und Firmendaten.

## Was sieht das Vertriebsteam?

![Dashboard mit fiktiven Unternehmensprofilen und Anrufstatus](assets/dashboard-demo.png)

[Detailansicht mit Quellen und Bewertung öffnen](assets/company-demo.png). Aus der gefilterten Ansicht lassen sich die Anrufliste und für Live-Profile ein Close-CSV erzeugen. Die optionale API-Synchronisierung erfordert eine Bestätigung und eine passende Close-Testorganisation.

## Live-Demo

1. **Demofirmen laden**. Sieben fiktive Profile veranschaulichen Rechercheergebnisse und offene Prüfungen.
2. **Taktfarn Fertigung** öffnen und vom Signal zum Beleg und zum Gesprächseinstieg gehen.
3. **Regalfunke Handel** ohne Mitarbeitendenzahl und **Bürowelle Verwaltungsservice** mit widersprüchlichen Angaben prüfen.
4. Die Nordtakt-Einträge zeigen eine ungeklärte Dublette. **Codefalter Software** veranschaulicht einen belegten Ausschluss.
5. Die **Anrufliste CSV** herunterladen. Die Close-Optionen bleiben für Demoprofile deaktiviert.

## Kosten und Skalierbarkeit

Die lokale Demo benötigt keine kostenpflichtigen API-Aufrufe. Bei einer Live-Suche begrenzen Budgets die Anfragen. Caches und die gezielte Nachrecherche reduzieren Wiederholungen. Größere Suchen können erweiterte Seitennavigation der Quellen und geplante Läufe nutzen. Anbietergrenzen, Nutzungsrechte, Laufzeit und Kosten bestimmen den Rahmen.

## Datenschutz und verantwortungsvolle Nutzung

Öffentliche geschäftliche Quellen und nachprüfbare Belege stehen im Vordergrund. Live-Daten und Zugänge bleiben lokal. Vor einer Kontaktaufnahme prüft das Team die Zulässigkeit gesondert. Die Anwendung erzeugt Gesprächseinstiege zur Prüfung und versendet keine Nachrichten. [Hinweise zu Quellen und Nutzungsbedingungen](third-party-notices.md#data-and-provider-terms).

## Build vs. Buy

| Eigenentwicklung | Externe Bausteine |
| --- | --- |
| Identitätsabgleich, Recherchelogik, Score und Begründung | Öffentliche Datenquellen und optionale Register- und Such-APIs |
| Dashboard, Prüfschritte und Anrufliste | CRM für den bestehenden Lead-Prozess |
| Regeln für Belege und Grenzen pro Lauf | Lokales Sprachmodell oder optionaler KI-Dienst |

## Nächste Schritte

- Zugangsschutz und Berechtigungen für einen gemeinsamen Betrieb ergänzen.
- Geplante Recherche mit festen Datenquellen und Budgets erproben.
- Qualität und tatsächliche Vertriebsübergaben über bestätigte Ergebnisse messen.

## Zusammenfassung

Ein unabhängiger Prototyp verbindet öffentlich belegte Firmendaten, aktuelle Anlässe und eine erklärbare Bewertung. Das Vertriebsteam sieht, welche Firmen recherchiert wurden, warum ein Gespräch sinnvoll sein könnte und welche Fragen vorab offen sind.
