# ltx-view

Visualisierung von LTX-Loggerdaten: Messwerte aus `.edt`-Dateien als Zeitreihen-Diagramme, optional mit
Kanal-Infos aus `iparam.lxp`. Reines ES-Modul ohne Build-Schritt, Diagramme mit [uPlot](https://github.com/leeoniya/uPlot)
(MIT, liegt unter `vendor/uplot/`).

Verwendet in **enviLog** (Bluetooth-App) und als eigenständige Seite, z. B. auf einem Server.

## Funktionen

- Messkanäle wahlweise ein Diagramm je Einheit, alle in einem Diagramm (Kombiniert: eine gemeinsame y-Achse ohne Trennung nach Einheiten, auch bei bis zu 90 Kanälen) oder ein Diagramm je SDI-12-Gerät (Nach SDI-12-Gerät: Adresse aus iparam,
  Cache-Kanäle beim Sensor davor, Kanäle ohne SDI-12 in einem eigenen Diagramm; nur mit iparam); Gerätewerte (Kanäle 90–99: Batterie, Innentemperatur …) getrennt
- y-Bereich je Diagramm mit Schalter „Auto | Fest“. Standard ist **Fest**: der beim Öffnen berechnete Bereich bleibt
  stehen (auch beim Zoomen und bei der Kanalauswahl), bis man ihn ändert: Rechteck im Diagramm aufziehen, Felder
  y min / y max, Leiste rechts; Doppelklick ins Diagramm = wieder alles. Die letzte Wahl des Schalters merkt sich der
  Viewer im Browser (localStorage `ltx-view.yMode`) und beginnt beim nächsten Öffnen damit (Option `yMode` geht vor).
  Berechnet wird der Bereich so (bei „Auto“ laufend, Felder y min / y max zeigen ihn dann grau): runde Grenzen (Vielfache von 1, 2, 5 × 10ⁿ,
  3–10 Schritte, die Schrittweite mit der besten Ausnutzung der Höhe, 3 % Rand) um die sichtbaren Werte. Ab 0 nur,
  wenn das höchstens ein Drittel der Höhe kostet (kleinster Wert ≤ ⅓ des größten, z. B. Niederschlag 0–12 → 0–14),
  sonst eng (Temperatur 15–25 → 14–26, Luftdruck 1003–1022 → 1000–1025); nur negative Werte gespiegelt. Bei „Auto“
  folgt er Zoom und Kanal ein/aus; eine eingegebene Zahl bleibt fest (die andere Grenze kann automatisch bleiben),
  leeres Feld oder Schalter „Auto“ = wieder automatisch. Schalter „Fest“ hält den gerade gezeigten Bereich (bleibt
  beim Zoomen und bei der Kanalauswahl stehen); er zeigt auch an, ob etwas fest eingestellt ist
- Leiste für die y-Achse rechts an jedem Diagramm, unter den Feldern y min / y max und dem Schalter (Gegenstück zur
  Übersicht über die Zeit): zeigt, wo die Werte der
  eingeschalteten Kanäle liegen, und als Fenster den gezeigten Bereich. Bei „Auto“ ohne Zutun automatisch (Fenster gestrichelt,
  folgt Zoom und Kanalauswahl). Fenster ziehen = Bereich verschieben, Ränder ziehen = y max / y min (die andere Grenze
  bleibt, wie sie ist, auch automatisch), daneben ziehen = neuer Bereich, daneben klicken = dorthin, Mausrad = zoomen (der Wert unter dem Zeiger bleibt stehen), Doppelklick =
  Bereich neu aus den sichtbaren Werten (bei „Auto“ wieder automatisch, bei „Fest“ bleibt er dann stehen); Tastatur ↑ ↓ (10 %, mit Umschalt ein ganzes Fenster), + −, 0 = wie Doppelklick. Gezogene Werte
  rasten auf runde Zahlen, die Felder y min / y max zeigen sie und bleiben gleichwertig. Die Leiste reicht um die
  halbe Spanne über die Werte hinaus (bei nur positiven Werten nicht unter 0) und wächst mit eingegebenen Grenzen.
  Am Handy nimmt nur das Fenster den Finger, daneben scrollt die Seite
- Anordnung untereinander oder als Kacheln nebeneinander (je Bereich Messwerte/Gerätewerte so viele Spalten, wie mit
  Mindestbreite passen, schmal eine; Kanalliste dann unter dem Diagramm, Diagramme etwas niedriger). Zeigt ein Bereich
  nur ein Diagramm, bleibt es groß
- Leiste oben: Diagramme per Klick ein-/ausschalten, wirkt sofort (Zoom/Zeitraum bleibt); vorgewählt sind die
  Messwert-Diagramme
- Kanalliste links neben jedem Diagramm (schmal/Handy und Kacheln: darunter), scrollt in beide Richtungen: senkrecht
  bei vielen Kanälen („Alle“/„Keine“ bleibt oben stehen), waagerecht bei Namen, die länger als die Spalte sind (nichts
  wird abgeschnitten). Klick = Kanal ein/aus, Doppelklick =
  nur dieser Kanal (noch einmal = wieder alle), Maus darüber = Kurve hervorheben; ab 4 Kanälen „Alle“/„Keine“
- gemeinsame Zeitachse: Ziehen = zoomen (alle Diagramme), Doppelklick (Handy: Doppeltipp) = ganz heraus: ganze Zeit
  und der ganze Wertebereich dieses Diagramms (alle Werte der eingeschalteten Kanäle; bei „Auto“ wieder automatisch).
  Steht die y-Achse eines Diagramms nicht auf Auto (Standard), zieht die Maus dort sofort ein Rechteck auf: Zeit und
  Wertebereich zugleich (unter 8 px Höhe nur die Zeit, unter 8 px Breite nur die Werte; die anderen Diagramme
  übernehmen nur die Zeit). Bei „Auto“ wählt Ziehen nur die Zeit. Zieht man über den Rand des Diagramms hinaus,
  folgt die Auswahl weiter der Maus (am Rand begrenzt), bis man loslässt. Zeitleiste: Schnellwahl (Alles und bis
  zu drei passende Zeiträume aus 30 Tage / 7 Tage / 1 Tag / 6 h / 1 h, je nach Datenlänge und Messabstand; der
  gezeigte ist markiert), − / + (Zeitraum verdoppeln / halbieren), Zeitraum frei über Von/Bis (schmal/Handy hinter
  dem Knopf „Zeitraum“, zusammen mit der Zeitzone)
- Übersicht über die ganze Messung (die ersten vier Messkanäle, bleibt beim Scrollen oben stehen): das Fenster zeigt
  den gezeigten Zeitraum und lässt sich verschieben, an den Rändern ziehen = Anfang/Ende ändern, daneben klicken =
  dorthin springen, ist alles gezeigt: Ziehen = Zeitraum wählen, Mausrad = zoomen (der Zeitpunkt unter dem Zeiger bleibt stehen), Doppelklick = alles. ‹ › = ein Fenster früher /
  später. Mit der Tastatur: ← → (10 %, mit Umschalt ein ganzes Fenster), + − , Pos1/Ende, 0 = alles. Darüber der
  gezeigte Zeitraum mit Dauer. Platz für eine eigene feste Kopfzeile der Host-Seite: `--lv-sticky-top` (ohne Angabe: bündig am oberen Rand des
  scrollenden Bereichs, auch in einem Dialog mit Innenabstand)
- am Handy/Tablet mit den Fingern: waagerecht wischen = Zeitachse verschieben, zwei Finger = zoomen, Doppeltipp =
  alles, Tippen = Werte an dieser Stelle; senkrecht wischen scrollt wie gewohnt die Seite. Mit Maus/Touchpad zusätzlich
  Strg + Rad (Touchpad: zwei Finger spreizen) = zoomen um die Mausposition, Umschalt + Rad oder waagerechtes Rad =
  verschieben. Das Fenster bleibt innerhalb der Daten, gezoomt wird bis auf vier Messabstände
- Werte am Cursor in einem schwebenden Feld (Layout bleibt ruhig), gleichzeitig in allen Diagrammen: die Zeit steht
  im Diagramm unter dem Zeiger, die anderen zeigen ihre Werte zu dieser Zeit neben ihren Kurven. Abschaltbar mit dem
  Knopf „Werte am Zeiger“ in der Zeitleiste (Linie und Punkte am Zeiger bleiben); die Wahl merkt sich der Viewer im
  Browser (localStorage `ltx-view.tip`)
- Messpunkte als kleine Punkte auf der Kurve, sobald sie beim Zoomen weit genug auseinander liegen (≥ 6 px)
- Zeitanzeige: Loggerzeit (UTC-Versatz aus iparam), UTC oder Ortszeit des Geräts
- zwischen normalen Messabständen wird verbunden (linear), bei Aussetzern nicht: der normale Abstand wird je Kanal
  aus den Daten ermittelt (Median der 8 Abstände davor bzw. danach), ein Abstand > 1,5 × normal davor **und**
  danach gilt als Aussetzer (also schon ein fehlender Wert). Wechselnde Intervalle (Parametersatz, Alarm-Intervall)
  bleiben verbunden. Fehlerwerte (`NoReply` …) sind immer Lücken; einzelne Werte zwischen Lücken als Punkt
- Markierungen: Reset (Marke oben), Alarmgrenzen aus iparam
- Hinweise: Fehlerwerte, Alarmwerte, ungültige Loggerzeit, nicht lesbare Zeilen
- hell/dunkel, Deutsch/Englisch

## Eigenständige Seite

`index.html` über einen beliebigen Webserver ausliefern (wegen ES-Modulen nicht per `file://`).

| Aufruf | Wirkung |
|---|---|
| `index.html` | Dateien öffnen oder hineinziehen (`.edt`, optional `iparam.lxp`; `data.edt.old` + `data.edt` gemeinsam möglich, die ältere Datei wird am Inhalt erkannt und zuerst gelesen) |
| `index.html?edt=/daten/x.edt&iparam=/daten/x_iparam.lxp` | Daten vom Server laden (gleiche Domain oder CORS) |
| `&lang=en`, `&title=Pegel Nord` | Sprache, Titel |

## Als Modul einbinden

Ordner `src/` und `vendor/` gemeinsam kopieren (relative Pfade bleiben erhalten). CSS wird automatisch geladen.

```js
import { createViewer } from './ltx-view/src/ltx-view.js'

const viewer = createViewer(document.getElementById('chart'), { lang: 'de' })
viewer.setData({ edt: edtText, iparam: iparamText })          // Texte; iparam optional
await viewer.loadUrls({ edt: '/daten/x.edt', iparam: '/daten/x_iparam.lxp' })
await viewer.loadFiles(inputElement.files)                     // Art wird am Inhalt erkannt
viewer.setOptions({ lang: 'en', theme: 'dark', time: 'utc' })
viewer.destroy()
```

Optionen von `createViewer(el, opts)`:

| Option | Standard | Bedeutung |
|---|---|---|
| `lang` | Browsersprache | `'de'` oder `'en'` |
| `theme` | `'auto'` | `'light'`, `'dark'`; `'auto'` = `data-theme` am `<html>`, sonst Systemeinstellung |
| `time` | `'logger'` bzw. `'local'` | `'logger'` (nur mit iparam), `'utc'`, `'local'` |
| `layout` | `'unit'` | Messkanäle: `'unit'` = ein Diagramm je Einheit, `'all'` = alle kombiniert in einem Diagramm (eine gemeinsame y-Achse), `'sdi'` = ein Diagramm je SDI-12-Gerät (braucht iparam, sonst wie `'unit'`); im Viewer umschaltbar (Kombiniert ab 2 Einheiten, SDI mit SDI-Adressen) |
| `yMin`, `yMax` | – | feste y-Grenze(n) im kombinierten Diagramm (fehlt = automatisch, siehe oben); im Viewer änderbar, `viewer.yRange` liefert den gezeigten Bereich, `viewer.yRanges` den aller Diagramme (Schlüssel = Diagramm; nicht aufgebaute: eingegebene Grenzen, `null` = automatisch) |
| `onLayout` | – | Rückruf `(layout)` nach Umschalten durch den Benutzer, z. B. zum Merken |
| `yMode` | zuletzt gewählt, sonst `'fix'` | Schalter „Auto | Fest“ der y-Achse, mit dem die Diagramme beginnen: `'fix'` = Bereich bleibt stehen, Ziehen = Rechteck; `'auto'` = Bereich folgt Zoom und Kanalauswahl, Ziehen = nur Zeit. Ohne Angabe nimmt der Viewer die letzte Wahl des Benutzers aus dem Browser (localStorage `ltx-view.yMode`); Getter `viewer.yMode` |
| `onYMode` | – | Rückruf `(yMode)` nach Umschalten durch den Benutzer |
| `tiles` | `false` | `true` = Diagramme als Kacheln nebeneinander; im Viewer umschaltbar (Untereinander/Kacheln), Getter `viewer.tiles` |
| `onTiles` | – | Rückruf `(tiles)` nach Umschalten durch den Benutzer |
| `tip` | zuletzt gewählt, sonst `true` | Feld mit den Werten am Zeiger zeigen; im Viewer umschaltbar (Knopf „Werte am Zeiger“). Ohne Angabe nimmt der Viewer die letzte Wahl aus dem Browser (localStorage `ltx-view.tip`); Getter `viewer.tip` |
| `onTip` | – | Rückruf `(tip)` nach Umschalten durch den Benutzer |
| `height`, `hkHeight` | `'auto'` | Diagrammhöhe in px oder `'auto'` (nach Fensterhöhe: Messwerte 300–560, Gerätewerte 200–320; als Kachel 220–400 bzw. 180–280; folgt, wenn sich die Fensterhöhe deutlich ändert, z. B. Handy gedreht) |
| `title` | – | Titel, falls weder iparam noch EDT einen Namen liefern |
| `injectCss` | `true` | CSS selbst laden; `false`, wenn die Host-Seite `src/ltx-view.css` und `vendor/uplot/uPlot.min.css` einbindet |

Farben lassen sich über CSS-Variablen `--lv-fg`, `--lv-muted`, `--lv-panel`, `--lv-border`, `--lv-grid`,
`--lv-accent`, `--lv-btn` … am Container überschreiben, die Mindestbreite einer Kachel über `--lv-tile-min`
(Standard `30em`), der Abstand der mitlaufenden Übersicht vom oberen Rand über `--lv-sticky-top` (Standard: bündig am oberen Rand des scrollenden Bereichs).

Nur die Parser (ohne DOM, auch in Node):

```js
import { parseEdt, parseIparam, buildSeries, joinEdt } from './ltx-view/src/ltx-view.js'
const series = buildSeries(parseEdt(edtText), parseIparam(iparamText), { gapFactor: 1.5 })
const both = parseEdt(joinEdt([dataEdt, dataEdtOld]))   // mehrere Dateien: älteste zuerst, Reihenfolge egal
```

## Tests

```sh
node --test test/*.test.mjs
```

## Quellen

LTX-Doku: „LTX-Logger EDT-Dateiformat“ (Stand 2026-05-08), „LTX-Parameterreferenz“.
