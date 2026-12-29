# DACH-Versuch im Fork

Nur im Testzweig. Unter der Adresse eines Builds dieses Zweigs aktiviert `?plan=dach&debug` den Versuch. `?plan=global&debug` ist die Kontrolle. Ohne Parameter bleibt die globale Auswahl aktiv. Die öffentliche Pages-Seite lädt den Hauptzweig.

## Auswahl und Grenzen

Bei einer frischen Messung belegt der Versuch maximal sieben der 18 ersten Plätze mit unterschiedlichen Orten in Deutschland, Österreich und der Schweiz. Elf oder mehr bleiben für den weltweiten Vergleich. Die folgenden Runden behalten 24 und 14 Plätze. Bei fortgesetzten Messungen kann die erste Runde entfallen. Für Vergleiche deshalb frisch starten. Der Modus für alle Server umgeht die Vorauswahl.

Die regionalen Kandidaten stammen aus dem vorhandenen Katalog. Standortunsicherheiten bis 100 km bleiben erhalten. Bei gleichem Wert hat ein noch nicht gewählter Betreiber Vorrang. Verschiedene Betreiber können trotzdem denselben Netzpfad nutzen. Der Versuch ändert weder Standortprior noch Schätzer, Geschwindigkeitskonstanten oder Kalibrierung. Der [Fetch-Standard](https://fetch.spec.whatwg.org/#main-fetch) verlangt bei `no-cors` das Folgen von Weiterleitungen. Der Browser kann hier Weiterleitungen, transparente Proxys oder Anycast nicht zuverlässig ausschließen. Diese Prüfung gehört zur externen Qualifizierung jedes Endpunkts.

Für die akzeptierte Laufzeit t in ms und Standortunsicherheit u in km bleibt die Obergrenze im Glasfasermodell min(π × 6371, t × 205,2 / 2 + u) km. Die Hälfte der Laufzeit ergibt hier eine Schranke für die Luftlinie, keine Annahme gleich langer Wege. Jeder Weg muss die Luftlinie mindestens einmal überbrücken. Das setzt voraus, dass die Antwort tatsächlich aus der angegebenen Region kommt und die angenommene Ausbreitungsgeschwindigkeit passt. Die Schätzung selbst kann durch Umwege deutlich abweichen.

## Standorte prüfen

- [Exoscale-Zonen](https://community.exoscale.com/platform/dc-zones/) für Wien, München, Genf.
- [Hetzner-Standorte](https://docs.hetzner.com/de/general/infrastructure-and-availability/data-centers-and-connection/) für Nürnberg und Falkenstein.
- [Oracle-Region Zürich](https://docs.oracle.com/en-us/iaas/releasenotes/changes/f5ad59ae-8328-48b0-9a24-122102822dc5/index.htm).
- Frankfurt nutzt den im Katalog angegebenen Vultr-Endpunkt. Keine unabhängige Bestätigung des Antwortorts für jede Verbindung. Auch die anderen Zonenangaben sind keine Live-Standortnachweise.

Lemgo ist ein simulierter Nutzerstandort. Kein neuer Messserver wurde aufgenommen. Vor Aufnahme eines Ziels sind eine Betreiberbestätigung für die konkrete HTTPS-Adresse, Eignung für wiederholte HEAD-Anfragen und unabhängige Standortprüfungen aus mehreren Netzen nötig. Betreiberanschrift, IP-Datenbank oder kurze Laufzeit aus einem Telekom-Anschluss allein reichen nicht.

## Feldtest im Telekom-Netz

Je Standort mindestens zehn frische Messpaare auf demselben Gerät, möglichst per LAN, ohne VPN und ohne parallele Downloads. Reihenfolge abwechseln, zu unterschiedlichen Tageszeiten wiederholen. Keine alten Messungen übernehmen. Für jedes Paar Fehler zur selben bekannten Referenz in km, Ausfälle, Uhrzeit und Anschlussart dokumentieren. Referenzposition lokal halten. Ergebnisse verschiedener Standorte und Anschlüsse getrennt auswerten. Bei wenigen Messungen einzelne Fehler und Median berichten. Für belastbare Aussagen zum Rand der Verteilung deutlich mehr Messungen sammeln. Aussagen über andere Provider bleiben offen.

## Simulation

`npx vitest run src/probe/dach.test.ts --reporter=verbose` vergleicht identische simulierte Laufzeiten pro Messpaar. Acht Referenzorte (Lemgo, Hamburg, München, Berlin, Wien, Innsbruck, Zürich, Genf), zehn Zufallsstarts je Ort und Szenario. Die Zusatzverzögerungen betreffen alle Frankfurter Ziele, alle Exoscale-Ziele oder alle östlich des jeweiligen Referenzorts liegenden Ziele. Keine gemessenen Telekom-Routen. Pro Szenario werden Median und 95. Perzentil der Luftlinienfehler aus 80 Paaren ausgewiesen. Der Test prüft Rechenregeln und endliche Ergebnisse, ein grüner Lauf belegt keine Überlegenheit.

## Vergleichsergebnisse in km (Median / P95)

| Szenario | Global | DACH |
| --- | ---: | ---: |
| Grundmodell | 28 / 172 | 28 / 172 |
| Frankfurt +12 ms | 29 / 172 | 32 / 173 |
| Exoscale +9 ms | 94 / 248 | 85 / 252 |
| Ziele östlich des Standorts +6 ms | 155 / 315 | 158 / 316 |

Kein allgemeiner Vorteil. Die regionale Auswahl bleibt optional. Insbesondere ein systematischer Umweg in einer Richtung ist mit dieser Methode schwer von tatsächlicher Entfernung zu trennen. Die einzelnen Szenarien nutzen dieselben Zufallsstarts und sind keine unabhängigen Stichproben. Wiederholte Feinmessungen und fehlgeschlagene HTTPS-Anfragen sind in der Simulation nicht enthalten.

[Prüflauf des Codes auf GitHub](https://github.com/detrees95/roughly-here/actions/runs/52533404052)
