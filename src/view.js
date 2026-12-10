/* view.js - Viewer: Diagramme (uPlot) fuer EDT-Daten, gemeinsame Zeitachse. Darstellung der Messkanaele waehlbar:
 * ein Diagramm je Einheit ('unit'), alle Messkanaele kombiniert in einem Diagramm ('all') mit EINER gemeinsamen
 * y-Achse ohne Trennung nach Einheiten (bis zu ~90 Kanaele: eine Achse je Einheit wird unlesbar) oder ein Diagramm je
 * SDI-12-Geraet ('sdi', Adresse aus iparam; ebenfalls eine y-Achse fuer alle Kanaele des Geraets). Der y-Bereich jedes
 * Diagramms steht als Zahlen in y min / y max im Diagrammkopf (aenderbar; "auto" berechnet runde Grenzen aus den
 * sichtbaren Werten, meist ab 0) und laesst sich mit der Leiste rechts am Diagramm schieben (makeYBar). Anordnung waehlbar: untereinander oder als Kacheln nebeneinander (je Bereich
 * Messwerte / Geraetewerte ein Raster, Spaltenzahl nach Breite).
 *
 *   const v = createViewer(element, { lang: 'de' })
 *   v.setData({ edt: text, iparam: text })          // iparam optional
 *
 * Bedienung: Leiste oben = Diagramme ein/aus (sofort, Zoom bleibt), Kanalliste links am Diagramm = Kanal ein/aus
 * (Doppelklick = nur dieser Kanal, Maus darueber = hervorheben),
 * Ziehen = zoomen (y-Achse fest, das ist der Standard: Rechteck = Zeit und Werte, bindRect; y-Achse automatisch: nur die Zeit, alle Diagramme), Doppelklick = alles (ganze Zeit, alle Werte), Zeitleiste = Schnellwahl, - / +, Von/Bis,
 * Uebersicht ueber die ganze Messung (bleibt beim Scrollen oben): Fenster verschieben, Raender ziehen, < > = ein Fenster weiter,
 * Finger: wischen = verschieben, zwei Finger = zoomen, Doppeltipp = alles; Strg + Rad = zoomen, Umschalt + Rad = verschieben, Rad auf der Uebersicht bzw. der y-Leiste = Zeit bzw. Werte zoomen,
 * Cursor rastet auf Messpunkte ein, Werte am Cursor im schwebenden Feld (verschiebt das Layout nicht) in allen Diagrammen. Messpunkte als kleine Punkte auf der Kurve,
 * sobald sie weit genug auseinander liegen (Zoom); einzelne Werte zwischen Luecken immer.
 */

import uPlot from '../vendor/uplot/uPlot.esm.js'
import { parseEdt, joinEdt, stripBom } from './edt.js'
import { parseIparam } from './iparam.js'
import { buildSeries, niceRange, sdiGroups, timePresets } from './series.js'
import { texts } from './i18n.js'

const PALETTE = ['#1f77b4', '#d62728', '#2ca02c', '#ff7f0e', '#9467bd', '#8c564b', '#e377c2', '#17becf', '#bcbd22', '#7f7f7f']
const color = i => i < PALETTE.length ? PALETTE[i] : `hsl(${Math.round((i * 137.508) % 360)} 65% 45%)`
const DAY = 86400
const TIP_ROWS = 12 // max. Kanaele im Werte-Feld
const PT_SIZE = 4 // Messpunkt (Durchmesser, px)
const PT_SPACE = 6 // Messpunkte erst zeigen, wenn sie mind. so weit (px) auseinander liegen
const ALL_KEY = 'all' // Gruppe 'alle Messkanaele' (Darstellung 'all'); andere Keys beginnen mit 'ch:'/'hk:'/'sdi:'
const LAYOUTS = ['all', 'unit', 'sdi']
const normLayout = v => LAYOUTS.includes(v) ? v : 'unit'
const RECT_MIN = 8 // Rechteck aufziehen: unter so vielen px in einer Richtung gilt nur die andere (Zittern der Hand)
const normYMode = v => v === 'auto' ? 'auto' : 'fix'
const YMODE_KEY = 'ltx-view.yMode' // localStorage: zuletzt gewaehlter Schalter Auto | Fest der y-Achse
// ohne Speicher (privates Fenster, gesperrt, kein Browser): null bzw. nichts merken
const storedYMode = () => { try { return localStorage.getItem(YMODE_KEY) } catch { return null } }
const storeYMode = m => { try { localStorage.setItem(YMODE_KEY, m) } catch { /* gilt nur fuer diese Sitzung */ } }
const TIP_KEY = 'ltx-view.tip' // localStorage: Werte-Feld am Zeiger '1' | '0' (zuletzt gewaehlt)
const storedTip = () => { try { const v = localStorage.getItem(TIP_KEY); return v == null ? null : v !== '0' } catch { return null } }
const storeTip = on => { try { localStorage.setItem(TIP_KEY, on ? '1' : '0') } catch { /* gilt nur fuer diese Sitzung */ } }
const OV_CHANS = 4 // max. Kurven in der Uebersicht
const NARROW = 640 // Viewer schmaler (px): Von/Bis und Zeitzone aufklappbar statt immer sichtbar
const LOW_WIN = 520 // Fenster niedriger (px, Handy quer): Diagramme so hoch, dass sie auf den Bildschirm passen
const AX_SIZE = 64 // Breite der y-Achse (Zahlen), in allen Diagrammen gleich -> Zeitachsen stehen untereinander

/* Linie einer Reihe fuer uPlot (series.paths). An Luecken (null) wird die Linie abgesetzt; undefined (Kanal hat zu
 * diesem Zeitpunkt keinen Eintrag) wird uebersprungen, die Linie also verbunden.
 * Warum eigen: uPlot zieht die Linie durch die Luecke und schneidet sie per Clip-Rechteck zwischen den Werten davor
 * und danach aus. Die Linie hat aber eine Breite: bei schmalen Luecken mit Sprung (herausgezoomt) bleibt am Rand ein
 * duenner senkrechter Strich stehen - eine angedeutete Linie, wo keine ist.
 * Viele Werte je Pixelspalte: nur Min/Max der Spalte zeichnen (wie uPlot). Koordinaten auf ganze Pixel gerundet
 * (uPlot verschiebt die Zeichnung selbst um die halbe Linienbreite). */
function gapPaths(u, si, i0, i1) {
    const xs = u.data[0], ys = u.data[si]
    const stroke = new Path2D()
    let pen = false // Linie laeuft (letzter Eintrag war ein Wert, keine Luecke)
    let colX = null, lo = 0, hi = 0, last = 0 // aktuelle Pixelspalte: Min, Max, letzter Wert
    const flush = () => {
        if (colX != null && lo !== hi) {
            stroke.lineTo(colX, lo)
            stroke.lineTo(colX, hi)
            stroke.lineTo(colX, last)
        }
        colX = null
    }
    for (let i = i0; i <= i1; i++) {
        const v = ys[i]
        if (v === undefined) continue
        if (v === null) {
            flush()
            pen = false
            continue
        }
        const x = Math.round(u.valToPos(xs[i], 'x', true))
        const y = Math.round(u.valToPos(v, 'y', true))
        if (pen && x === colX) {
            if (y < lo) lo = y
            if (y > hi) hi = y
            last = y
            continue
        }
        flush()
        if (pen) stroke.lineTo(x, y)
        else stroke.moveTo(x, y)
        pen = true
        colX = x
        lo = hi = last = y
    }
    flush()
    return { stroke, fill: null, clip: null, band: null, gaps: null, flags: 0 }
}

// Stylesheets einmal je Seite einbinden -> Promise, erfuellt wenn geladen (oder fehlgeschlagen)
let cssReady = null, cssLoaded = false
function injectCss() {
    if (cssReady) return cssReady
    if (typeof document === 'undefined') return (cssReady = Promise.resolve())
    const wait = []
    for (const rel of ['../vendor/uplot/uPlot.min.css', './ltx-view.css']) {
        const href = new URL(rel, import.meta.url).href
        if (document.querySelector(`link[href="${href}"]`)) continue
        const l = document.createElement('link')
        l.rel = 'stylesheet'
        l.href = href
        wait.push(new Promise(r => { l.addEventListener('load', r); l.addEventListener('error', r) }))
        document.head.appendChild(l)
    }
    if (!wait.length) cssLoaded = true // schon eingebunden (z. B. von der Seite selbst)
    cssReady = Promise.all(wait).then(() => { cssLoaded = true })
    return cssReady
}

function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
// Zoomfaktor eines Mausrad-Ereignisses (> 1 = heraus): eine Raste (100) = Faktor 1,35; Touchpad liefert viele kleine
// Schritte, Firefox meldet das Mausrad in Zeilen
const wheelFactor = ev => Math.exp(clamp(ev.deltaY * (ev.deltaMode === 1 ? 33 : 1), -30, 30) * 0.01)
// v auf ein rundes Raster (1, 2, 5 x 10^n, mindestens raw fein): mit der Maus gezogene Grenzen sollen runde Zahlen sein
function roundTo(v, raw) {
    if (!(raw > 0)) return v
    const p10 = Math.pow(10, Math.floor(Math.log10(raw)))
    const q = p10 * ([1, 2, 5, 10].find(m => m * p10 >= raw) ?? 10)
    return Number((Math.round(v / q) * q).toPrecision(12))
}
const p2 = n => String(n).padStart(2, '0')

function offText(sec) {
    const a = Math.abs(sec)
    return `UTC${sec < 0 ? '-' : '+'}${p2(Math.floor(a / 3600))}:${p2(Math.floor(a % 3600 / 60))}`
}

// Dauer eines Zeitraums, grob: "12 d", "3 d 4 h", "2 h 30 min", "41 min"
function spanText(sec) {
    sec = Math.round(sec)
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60)
    if (d >= 10) return `${Math.round(sec / 86400)} d`
    if (d) return h ? `${d} d ${h} h` : `${d} d`
    if (h) return m ? `${h} h ${m} min` : `${h} h`
    return m ? `${m} min` : `${sec} s`
}

function durText(sec) {
    if (sec % 86400 === 0) return `${sec / 86400} d`
    if (sec % 3600 === 0) return `${sec / 3600} h`
    if (sec % 60 === 0) return `${sec / 60} min`
    return `${sec} s`
}

/* el: Container (wird geleert), opts:
 *   lang       'de' | 'en' (Standard: Browsersprache)
 *   theme      'auto' | 'light' | 'dark' ('auto': data-theme am <html>, sonst Systemeinstellung)
 *   time       'logger' | 'utc' | 'local' (Standard: 'logger', wenn der UTC-Versatz aus iparam bekannt ist, sonst 'local')
 *   layout     'unit' (ein Diagramm je Einheit, Standard) | 'all' (alle Messkanaele kombiniert, eine y-Achse) |
 *              'sdi' (ein Diagramm je SDI-12-Geraet, braucht iparam; sonst wie 'unit')
 *   yMin, yMax y-Bereich im kombinierten Diagramm (Standard: aus den Daten, meist ab 0); im Viewer aenderbar wie
 *              der Bereich jedes anderen Diagramms
 *   onLayout   Rueckruf (layout) nach Umschalten durch den Benutzer, z. B. zum Merken
 *   yMode      'fix' | 'auto': Schalter Auto | Fest der y-Achse, mit dem die Diagramme beginnen. 'fix': der zuerst
 *              berechnete Bereich bleibt stehen, Ziehen im Diagramm = Rechteck (Zeit und Werte); 'auto': der Bereich
 *              folgt Zoom und Kanalauswahl, Ziehen = nur die Zeit. Ohne Angabe: was der Benutzer zuletzt gewaehlt hat
 *              (der Viewer merkt es sich selbst im Browser, localStorage 'ltx-view.yMode'), beim ersten Mal 'fix'
 *   onYMode    Rueckruf (yMode) nach Umschalten durch den Benutzer
 *   tiles      true: Diagramme als Kacheln nebeneinander (Standard false: untereinander)
 *   onTiles    Rueckruf (tiles) nach Umschalten durch den Benutzer
 *   tip        true | false: schwebendes Feld mit den Werten am Zeiger zeigen (Knopf "Werte am Zeiger" in der
 *              Zeitleiste). Ohne Angabe: was der Benutzer zuletzt gewaehlt hat (localStorage 'ltx-view.tip'), sonst true
 *   onTip      Rueckruf (tip) nach Umschalten durch den Benutzer
 *   height     Hoehe je Messwert-Diagramm in px oder 'auto' (nach Fensterhoehe, 300-560, als Kachel 220-400),
 *              hkHeight dito (200-320, als Kachel 180-280)
 *   injectCss  CSS automatisch laden (true)
 *   title      Titel, falls weder iparam noch EDT einen Namen liefern */
export function createViewer(el, opts = {}) {
    const o = { theme: 'auto', height: 'auto', hkHeight: 'auto', injectCss: true, ...opts }
    // Solange das CSS laedt, stimmen die Breiten nicht (Kanalliste, Diagrammflaeche): wurde schon gezeichnet, danach
    // neu aufbauen. Sonst ist beim ersten Oeffnen das Diagramm zu breit und rechts unter der Kanalliste abgeschnitten
    if (o.injectCss) injectCss()
    let cssWait = !!o.injectCss && !cssLoaded, drawnEarly = false, dead = false
    if (cssWait) cssReady.then(() => {
        cssWait = false
        if (drawnEarly && !dead && st.series) render()
    })
    const st = {
        edt: null, ip: null, ipError: '', series: null, plots: [], tips: new Map(),
        info: new WeakMap(), // Diagramm -> { hk, tiled, sec } (fuer die Hoehe nach einer Groessenaenderung des Fensters)
        sdi: [], // Gruppen der Darstellung 'sdi' (leer: keine SDI-Adressen bekannt)
        syncing: false, building: false, hover: null,
        gen: 0, // Zaehler der Aufbauten (renderCharts), siehe makeNav
        ov: null, // Uebersicht des aktuellen Aufbaus
        whenOpen: false, // schmal: Von/Bis und Zeitzone aufgeklappt
        time: o.time ?? null,
        layout: normLayout(o.layout), // gewaehlt; gilt nur, wenn mit den Daten moeglich (curLayout)
        tiles: !!o.tiles, // Kacheln nebeneinander statt untereinander
        tip: !!(o.tip ?? storedTip() ?? true), // Werte-Feld am Zeiger zeigen (Knopf in der Zeitleiste)
        on: new Set(), // Gruppen-Keys der angezeigten Diagramme
        off: new Map(), // Gruppen-Key -> Set ausgeblendeter Kanaele
        range: null, // gewaehlter Zeitraum in UTC-Sekunden { min, max } (bleibt bei Zeitzonen-Wechsel)
        yr: new Map(), // Gruppen-Key -> feste y-Grenzen { min, max } (Felder y min / y max, null = automatisch)
        yMode: normYMode(o.yMode ?? storedYMode()), // Schalter Auto | Fest, mit dem ein Diagramm beginnt (zuletzt gewaehlt)
        ym: new Map(), // Gruppen-Key -> 'auto' | 'fix': Schalter der Diagramme, die es mit diesen Daten schon gab
        ybars: [], // Leisten fuer die y-Achse der aufgebauten Diagramme (makeYBar)
        ycur: new Map(), // Gruppen-Key -> aktuell gezeigter y-Bereich { min, max } der aufgebauten Diagramme
    }
    // y-Bereich des kombinierten Diagramms aus den Optionen (ungueltig -> berechnen)
    function yInit() {
        const f = v => typeof v === 'number' && Number.isFinite(v) ? v : null
        let min = f(o.yMin), max = f(o.yMax)
        if (min != null && max != null && min >= max) min = max = null
        return { min, max }
    }
    st.yr.set(ALL_KEY, yInit())
    const yFix = key => (st.ym.get(key) ?? st.yMode) === 'fix'
    const syncKey = 'lv' + Math.random().toString(36).slice(2)
    el.classList.add('lv')
    let t = texts(o.lang)
    let locale = 'en-GB'

    const mql = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null
    const onScheme = () => { if (o.theme === 'auto') api.refresh() }
    mql?.addEventListener?.('change', onScheme)
    // Diagrammbreite folgt der eigenen Flaeche (.lv-plot, wird je Diagramm beobachtet), nicht nur dem Container:
    // die Flaeche aendert sich auch durch die Kanalliste daneben oder CSS, das spaeter wirkt
    const isNarrow = () => el.clientWidth < NARROW
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
        // schmal <-> breit aendert die Hoehe der Zeitleiste und damit die des beobachteten Containers: erst im
        // naechsten Bild umschalten, sonst meldet der Browser eine ResizeObserver-Schleife (Handy gedreht)
        if (isNarrow() !== el.classList.contains('lv-narrow')) requestAnimationFrame(() => el.classList.toggle('lv-narrow', isNarrow()))
        stickyPad()
        for (const p of st.plots) {
            const w = p.root.parentElement?.clientWidth
            if (w && w !== p.width) p.setSize({ width: w, height: p.height })
        }
    }) : null
    ro?.observe(el)

    // Die Uebersicht haftet oben im scrollenden Bereich. Scrollt nicht die Seite, sondern ein Element mit Innenabstand
    // (z. B. ein Dialog), bliebe sie um diesen Abstand tiefer stehen und das Diagramm schiene darueber durch:
    // den Abstand als --lv-pad-top melden, das CSS zieht ihn ab (--lv-sticky-top der Host-Seite geht vor)
    function stickyPad() {
        let pad = 0
        for (let e = el.parentElement; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
            const cs = getComputedStyle(e)
            if (/auto|scroll|overlay/.test(cs.overflowY)) { pad = parseFloat(cs.paddingTop) || 0; break }
        }
        const v = pad + 'px'
        if (el.style.getPropertyValue('--lv-pad-top') !== v) el.style.setProperty('--lv-pad-top', v)
    }

    function themeName() {
        if (o.theme === 'light' || o.theme === 'dark') return o.theme
        const ht = document.documentElement.dataset.theme
        if (ht === 'dark' || ht === 'light') return ht
        return mql?.matches ? 'dark' : 'light'
    }
    const cssVar = (name, fb) => getComputedStyle(el).getPropertyValue(name).trim() || fb

    // tiled: Diagramm steht als Kachel neben anderen -> niedriger, damit mehr auf einen Blick passt
    const winH = () => typeof innerHeight === 'number' ? innerHeight : 800
    let vh = winH() // Fensterhoehe, nach der die automatischen Hoehen berechnet sind
    function plotHeight(hk, tiled) {
        const h = hk ? o.hkHeight : o.height
        if (typeof h === 'number') return h
        // niedriges Fenster (Handy quer): die Mindesthoehen waeren hoeher als der Bildschirm -> Diagramm samt Zeitachse
        // soll ohne Scrollen zu sehen sein
        if (vh < LOW_WIN) return clamp(Math.round(vh * (hk ? 0.5 : 0.58)), 150, 300)
        if (tiled) return hk ? clamp(Math.round(vh * 0.26), 180, 280) : clamp(Math.round(vh * 0.36), 220, 400)
        return hk ? clamp(Math.round(vh * 0.3), 200, 320) : clamp(Math.round(vh * 0.5), 300, 560)
    }
    // Kanallisten gleich breit, damit die Zeitachsen aller Diagramme untereinander stehen. Gemessen wird der
    // breiteste Eintrag (gleich, ob die Liste gerade links oder - schmal - unter dem Diagramm steht)
    function fitLegends(panels) {
        panels.style.removeProperty('--lv-legw')
        let legW = 0
        for (const ul of panels.querySelectorAll('.lv-legend')) {
            const cap = 15 * (parseFloat(getComputedStyle(ul).fontSize) || 12)
            // offsetWidth statt getBoundingClientRect: bleibt richtig, waehrend die Host-Seite den Viewer skaliert einblendet
            // (Dialog-Animation) - sonst wird zu schmal gemessen und der laengste Name abgeschnitten; + 1 fuer die Rundung
            for (const li of ul.querySelectorAll('li:not(.lv-leg-all)')) legW = Math.max(legW, Math.min(cap, li.offsetWidth + 1))
        }
        if (!legW) return
        panels.style.setProperty('--lv-legw', Math.ceil(legW) + 'px')
        // viele Kanaele: die Liste scrollt senkrecht, ihr Rollbalken nimmt den Namen Platz weg -> um seine Breite breiter
        let bar = 0
        for (const ul of panels.querySelectorAll('.lv-legend')) if (ul.scrollHeight > ul.clientHeight + 1) bar = Math.max(bar, ul.offsetWidth - ul.clientWidth)
        if (bar) panels.style.setProperty('--lv-legw', Math.ceil(legW + bar) + 'px')
    }
    // Fenstergroesse geaendert (Handy gedreht, Fenster gezogen). Breite: Kanallisten neu messen - die Host-Seite kann
    // je nach Breite andere Schrift/Abstaende haben, die Liste waere sonst abgeschnitten (die Diagrammbreite selbst
    // fuehrt der ResizeObserver nach). Hoehe: automatische Diagrammhoehen nachfuehren, aber nur bei deutlicher
    // Aenderung - am Handy aendert schon die ein-/ausfahrende Adressleiste beim Scrollen die Hoehe
    const winW = () => typeof innerWidth === 'number' ? innerWidth : 0
    let vw = winW(), hRaf = 0
    const onWinResize = () => {
        if ((winW() === vw && Math.abs(winH() - vh) < 100) || hRaf) return
        hRaf = requestAnimationFrame(() => {
            hRaf = 0
            const panels = el.querySelector('.lv-panels')
            if (winW() !== vw && panels && st.plots.length) fitLegends(panels)
            vw = winW()
            if (Math.abs(winH() - vh) < 100) return
            vh = winH()
            for (const p of st.plots) {
                const i = st.info.get(p)
                const h = plotHeight(i.hk, i.tiled)
                if (h === p.height) continue
                i.sec.style.setProperty('--lv-h', h + 'px')
                p.setSize({ width: p.width, height: h })
            }
        })
    }
    if (typeof addEventListener === 'function') addEventListener('resize', onWinResize)
    // Finger tippt neben das Diagramm, dessen Werte gerade gezeigt werden: Cursor und Werte-Feld weg. (Mit der Maus
    // erledigt das mouseleave; nach einem selbst ausgewerteten Tippen - siehe bindNav - kommt keins.)
    const onDocDown = ev => {
        const u = st.hover
        if (!u || ev.pointerType !== 'touch' || u.over.contains(ev.target)) return
        st.hover = null
        u.setCursor({ left: -10, top: -10 }, true, true)
    }
    if (typeof document !== 'undefined') document.addEventListener('pointerdown', onDocDown, true)

    // Zeitmodus -> Verschiebung (s) und uPlot-Zeitzone
    function timeMode() {
        const off = st.ip?.utcOffset
        let m = st.time ?? (Number.isInteger(off) ? 'logger' : 'local')
        if (m === 'logger' && !Number.isInteger(off)) m = 'local'
        return { mode: m, shift: m === 'logger' ? off : 0, utc: m !== 'local' }
    }

    // Zeitpunkt (bereits verschoben) -> Teile [J, M, T, h, m, s] in der Anzeige-Zeitzone
    function parts(v, tm) {
        const d = new Date(Math.round(v) * 1000)
        return tm.utc
            ? [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]
            : [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]
    }
    function fmtTime(v, tm) {
        const g = parts(v, tm)
        const date = locale === 'de-DE' ? `${p2(g[2])}.${p2(g[1])}.${g[0]}` : `${g[0]}-${p2(g[1])}-${p2(g[2])}`
        return `${date} ${p2(g[3])}:${p2(g[4])}${g[5] ? ':' + p2(g[5]) : ''}`
    }
    // <input type="datetime-local"> <-> Zeitpunkt (verschoben)
    function toInput(v, tm) {
        const g = parts(v, tm)
        return `${g[0]}-${p2(g[1])}-${p2(g[2])}T${p2(g[3])}:${p2(g[4])}`
    }
    function fromInput(s, tm) {
        if (!s) return null
        const ms = tm.utc ? Date.parse(s + ':00Z') : new Date(s).getTime()
        return Number.isFinite(ms) ? ms / 1000 : null
    }

    function axisStamps() {
        const de = locale === 'de-DE'
        const dm = de ? '{D}.{M}.' : '{M}/{D}'
        const dmy = de ? '{D}.{M}.{YYYY}' : '{YYYY}-{MM}-{DD}'
        const _ = null
        return [
            [365 * DAY, '{YYYY}', _, _, _, _, _, _, 1],
            [28 * DAY, '{MMM}', '\n{YYYY}', _, _, _, _, _, 1],
            [DAY, dm, '\n{YYYY}', _, _, _, _, _, 1],
            [3600, '{HH}:{mm}', '\n' + dmy, _, '\n' + dm, _, _, _, 1],
            [60, '{HH}:{mm}', '\n' + dmy, _, '\n' + dm, _, _, _, 1],
            [1, ':{ss}', '\n' + dmy + ' {HH}:{mm}', _, '\n' + dm + ' {HH}:{mm}', _, '\n{HH}:{mm}', _, 1],
        ]
    }

    function destroyPlots() {
        for (const p of st.plots) {
            if (p.root.parentElement) ro?.unobserve(p.root.parentElement)
            p.destroy()
        }
        for (const b of st.ybars) b.destroy()
        st.ybars = []
        st.plots = []
        st.tips.clear()
        st.ycur.clear()
        st.hover = null
    }

    // withSdi: SDI-Adresse anhaengen (nicht im Diagramm eines SDI-Geraets, dort steht sie im Titel)
    function chanLabel(c, withSdi = true) {
        if (c.hk) return t.hk[c.ch] ?? `${t.channel} ${c.ch}`
        let s = `${t.channel} ${c.ch}`
        const sdi = c.meta?.sdi ?? c.meta?.srcSdi // Cache-Kanal: Adresse des Sensors, aus dessen Cache er liest
        if (sdi && withSdi) s += ` (SDI ${sdi.addr})`
        return s
    }

    // Name eines Kanals in Liste/Werte-Feld; in Diagrammen mit gemischten Einheiten (kombiniert, SDI-Geraet) mit
    // Einheit (die Achse hat keine)
    function seriesLabel(g, c) {
        return g.mixed ? `${chanLabel(c, !g.bySdi)} · ${c.unit || t.noUnit}` : chanLabel(c)
    }

    const sdiName = g => g.sdi != null ? t.sdiDevice(g.sdi) : t.noSdi
    const unitsHtml = units => `<small>${esc(units.map(u => u || t.noUnit).join(', '))}</small>`

    // Waehlbare Darstellungen der Messkanaele: Kombiniert / Nach Einheiten ab 2 Einheiten, Nach SDI-12-Geraet, wenn
    // iparam SDI-Adressen liefert. Die gewaehlte gilt nur, wenn sie dabei ist, sonst 'unit'
    function layoutsOf(s) {
        const res = s.groups.filter(g => !g.hk).length > 1 ? ['all', 'unit'] : ['unit']
        if (st.sdi.length) res.push('sdi')
        return res
    }
    const curLayout = s => layoutsOf(s).includes(st.layout) ? st.layout : 'unit'

    // Diagramme der aktuellen Darstellung: 'all' fasst die Messkanaele (ab 2 Einheiten) zu einem Diagramm zusammen,
    // 'sdi' teilt sie nach SDI-12-Geraet auf; Geraetewerte (HK) immer nach Einheit
    function viewGroups(s) {
        const hk = s.groups.filter(g => g.hk)
        const lay = curLayout(s)
        if (lay === 'sdi') return [...st.sdi, ...hk]
        if (lay !== 'all') return s.groups
        const meas = s.groups.filter(g => !g.hk)
        const channels = meas.flatMap(g => g.channels).sort((a, b) => a.ch - b.ch)
        return [{ key: ALL_KEY, hk: false, all: true, mixed: true, unit: '', units: meas.map(g => g.unit), channels }, ...hk]
    }

    // Titel (HTML): Einheit bzw. HK-Name; fruehere Einheiten der Kanaele (anderer Parametersatz) gedimmt
    function groupTitle(g) {
        if (g.all) return esc(t.allChannels) + ' ' + unitsHtml(g.units)
        if (g.bySdi) return esc(sdiName(g)) + ' ' + unitsHtml(g.units)
        const unit = g.unit || t.noUnit
        if (g.hk) return esc(`${g.channels.map(c => chanLabel(c)).join(', ')} · ${unit}`)
        const older = [...new Set(g.channels.flatMap(c => c.units))].filter(u => u !== g.unit).map(u => u || t.noUnit)
        return esc(unit) + (older.length ? ` <small>${esc(t.unitChanged)}: ${esc(older.join(', '))}</small>` : '')
    }

    // ---------- Cursor rastet ein: naechster Zeitpunkt, an dem ein sichtbarer Kanal des Diagramms einen Messwert hat ----------
    function hasValue(u, k) {
        for (let i = 1; i < u.series.length; i++) if (u.series[i].show && typeof u.data[i][k] === 'number') return true
        return false
    }
    function snapIdx(u, xv) {
        const xd = u.data[0]
        let lo = 0, hi = xd.length
        while (lo < hi) { // erster Index mit xd >= xv
            const m = (lo + hi) >> 1
            if (xd[m] < xv) lo = m + 1
            else hi = m
        }
        let l = lo - 1, r = lo
        while (l >= 0 && !hasValue(u, l)) l--
        while (r < xd.length && !hasValue(u, r)) r++
        if (l < 0) return r < xd.length ? r : null
        if (r >= xd.length) return l
        return xv - xd[l] <= xd[r] - xv ? l : r
    }

    // ---------- Werte am Cursor: schwebendes Feld im Diagramm (kein Einfluss auf das Layout) ----------
    // In allen Diagrammen gleichzeitig: im Diagramm unter der Maus (bzw. dem getippten) mit Zeit und beim Zeiger,
    // in den anderen an der Cursor-Linie auf Hoehe der Kurven nur die Werte - so liest man alle Groessen zum selben
    // Zeitpunkt ab
    function updateTip(u, tm, nf) {
        const tip = st.tips.get(u)
        if (!tip) return
        if (!st.tip) { // ausgeschaltet: Cursor-Linie und Punkte auf den Kurven bleiben, nur das Feld nicht
            tip.hidden = true
            return
        }
        const { left, top } = u.cursor
        const idx = u.cursor.idxs?.[0] ?? u.cursor.idx
        const main = st.hover === u
        const rows = []
        if (idx != null && left != null && left >= 0) {
            for (let i = 1; i < u.series.length; i++) {
                if (!u.series[i].show) continue
                const v = u.data[i][idx] // nur Werte genau an diesem Zeitpunkt
                if (v !== undefined) rows.push([i, v])
            }
        }
        if (idx == null || left == null || left < 0 || (!main && !rows.length)) {
            tip.hidden = true
            return
        }
        tip.innerHTML = (main ? `<div class="lv-tip-t">${esc(fmtTime(u.data[0][idx], tm))}</div>` : '')
            + rows.slice(0, TIP_ROWS).map(([i, v]) => `<div class="lv-tip-r"><i style="background:${color(i - 1)}"></i>`
                + `<span>${esc(u.series[i].label)}</span><b>${v === null ? '–' : esc(nf.format(v))}</b></div>`).join('')
            + (rows.length > TIP_ROWS ? `<div class="lv-tip-more">${esc(t.more(rows.length - TIP_ROWS))}</div>` : '')
        tip.hidden = false
        const W = u.over.clientWidth, H = u.over.clientHeight
        const w = tip.offsetWidth, h = tip.offsetHeight
        let x = left + 14
        if (x + w > W) x = left - w - 14
        let y = top + 14
        if (!main) { // auf Hoehe der Messpunkte (Mittel), ohne Werte (nur Luecken) in der Mitte
            const ys = rows.filter(r => r[1] !== null).map(r => u.valToPos(r[1], 'y'))
            y = (ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : H / 2) - h / 2
        }
        if (y + h > H) y = H - h
        tip.style.transform = `translate(${Math.max(0, Math.round(x))}px, ${Math.max(0, Math.round(y))}px)`
    }

    // y-Achse: eine links, in allen Diagrammen gleich breit (auch kombiniert: keine Achse je Einheit)
    function yAxes(fg, grid, nf) {
        return [{ stroke: fg, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid }, size: AX_SIZE,
            values: (u, splits) => splits.map(v => v == null ? '' : nf.format(v)) }]
    }

    // y-Bereich eines Diagramms (uPlot scales.y.range, laeuft bei jedem Zoom und Kanal ein/aus): feste Grenzen
    // aus st.yr bleiben, fehlende automatisch per niceRange aus den sichtbaren Werten (dmin/dmax liefert uPlot:
    // eingeschaltete Kanaele im gezeigten Zeitraum). Schalter auf Fest und noch keine Grenze (neues Diagramm, Bereich
    // in der Leiste zurueckgesetzt): der so berechnete Bereich bleibt ab jetzt stehen
    function yRangeFn(key) {
        return (u, dmin, dmax) => {
            const { min, max } = st.yr.get(key) ?? { min: null, max: null }
            if (min != null && max != null) return [min, max]
            const r = dmin == null ? null : niceRange(dmin, dmax)
            if (min == null && max == null) {
                if (r && yFix(key)) st.yr.set(key, { min: r[0], max: r[1] })
                return r ?? [0, 1]
            }
            // eine Grenze eingegeben, die andere automatisch: muss dazu passen, sonst |Grenze| (bzw. 1) Abstand
            if (min != null) return [min, r && r[1] > min ? r[1] : min + (Math.abs(min) || 1)]
            return [r && r[0] < max ? r[0] : max - (Math.abs(max) || 1), max]
        }
    }

    /* Zeitachse mit Fingern und Rad bedienen. uPlot selbst kennt nur die Maus (Ziehen = zoomen); am Handy liess sich
     * sonst nur ueber die Knoepfe und Von/Bis zoomen.
     *   Finger:  waagerecht wischen = verschieben, zwei Finger = zoomen, Doppeltipp = alles. Senkrechtes Wischen
     *            bleibt beim Browser (CSS touch-action: pan-y) und scrollt die Seite; Tippen zeigt wie bisher die Werte.
     *   Rad:     Strg + Rad (Touchpad: zwei Finger spreizen) = zoomen um die Mausposition, Umschalt + Rad bzw.
     *            waagerechtes Rad = verschieben. Das Rad allein scrollt weiter die Seite.
     * nav: Zeitfenster (makeNav), gemeinsam mit Knoepfen und Uebersicht */
    function bindNav(u, nav, yReset) {
        const over = u.over
        const { full, win, zoomed, queue } = nav
        if (!(full > 0)) return

        const pts = new Map() // Finger auf dem Diagramm: pointerId -> { x, y }
        let g = null // Stand beim Aufsetzen bzw. Abheben eines Fingers
        let moved = false, multi = false, lastTap = null
        const centerX = () => { let x = 0; for (const p of pts.values()) x += p.x; return x / pts.size }
        const dist = () => { const [a, b] = [...pts.values()]; return b ? Math.hypot(a.x - b.x, a.y - b.y) : 0 }
        const begin = () => {
            const r = over.getBoundingClientRect()
            const [min, max] = nav.view()
            g = { left: r.left, w: r.width || 1, min, span: max - min, x: centerX(), d: dist() }
        }
        const end = ev => {
            if (!pts.delete(ev.pointerId)) return
            if (pts.size) { begin(); return }
            const tap = !moved && !multi && ev.type === 'pointerup'
            g = null
            moved = multi = false
            if (!tap) { lastTap = null; return }
            // Werte am getippten Punkt zeigen. Das tun auch die Maus-Ersatzereignisse des Browsers, sie bleiben aber
            // kurz nach einem Wischen aus (Chrome verschluckt das Tippen)
            const r = over.getBoundingClientRect()
            st.hover = u
            u.setCursor({ left: ev.clientX - r.left, top: ev.clientY - r.top }, true, true)
            if (lastTap && ev.timeStamp - lastTap.t < 350 && Math.hypot(ev.clientX - lastTap.x, ev.clientY - lastTap.y) < 30) {
                lastTap = null
                nav.all()
                yReset() // Doppeltipp zoomt wie der Doppelklick ganz heraus: Zeit und Werte
            } else lastTap = { t: ev.timeStamp, x: ev.clientX, y: ev.clientY }
        }
        over.addEventListener('pointerdown', ev => {
            if (ev.pointerType !== 'touch' || pts.size > 1) return
            pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY })
            if (pts.size > 1) multi = true
            begin()
        })
        over.addEventListener('pointermove', ev => {
            const p = pts.get(ev.pointerId)
            if (!p) return
            p.x = ev.clientX
            p.y = ev.clientY
            const x = centerX(), d = dist()
            const pinch = pts.size > 1 && g.d > 20
            if (!moved) { // kleines Zittern beim Tippen ist noch keine Geste
                if (Math.abs(x - g.x) < 6 && !(pinch && Math.abs(d - g.d) > 6)) return
                moved = true
                u.setCursor({ left: -10, top: -10 }, true, true) // Cursor und Werte-Feld weg, solange die Finger schieben
            }
            const span = pinch ? zoomed(g.span, g.d / Math.max(d, 20)) : Math.min(g.span, full)
            // der Zeitpunkt, der beim Aufsetzen unter den Fingern lag, bleibt unter den Fingern
            queue(win(g.min + (g.x - g.left) / g.w * g.span, (x - g.left) / g.w, span))
        })
        over.addEventListener('pointerup', end)
        over.addEventListener('pointercancel', end)

        over.addEventListener('wheel', ev => {
            const [min, max] = nav.view() // mehrere Schritte in einem Bild bauen aufeinander auf
            const span = max - min
            const unit = ev.deltaMode === 1 ? 33 : 1 // Firefox meldet das Mausrad in Zeilen
            if (ev.ctrlKey) {
                ev.preventDefault() // sonst zoomt der Browser die Seite
                const r = over.getBoundingClientRect()
                const f = clamp((ev.clientX - r.left) / (r.width || 1), 0, 1)
                queue(win(min + f * span, f, zoomed(span, wheelFactor(ev))))
                return
            }
            const dx = (ev.deltaX || (ev.shiftKey ? ev.deltaY : 0)) * unit
            if (!dx || Math.abs(ev.deltaY) > Math.abs(dx) || span >= full) return // nichts zu schieben: Seite scrollt
            ev.preventDefault()
            queue(win(min + dx / (over.clientWidth || 1) * span, 0, span))
        }, { passive: false })
    }

    /* Zeitfenster der Ansicht: eine Stelle fuer Knoepfe, Finger, Rad und Uebersicht. x0..x1 = Zeitbereich der Daten
     * (das Fenster bleibt darin), minSpan = kleinstes Fenster beim Zoomen, cur() = gezeigtes Fenster [min, max],
     * setX(min, max) setzt es, ok() = dieser Aufbau gilt noch (spaete Rueckrufe eines frueheren Aufbaus tun nichts) */
    function makeNav(x0, x1, minSpan, cur, setX, ok) {
        const full = x1 - x0
        let raf = 0, want = null
        const nav = {
            x0, x1, full, minSpan,
            // gezeigtes Fenster; ein gesetztes, noch nicht gezeichnetes hat Vorrang
            view: () => raf ? want : cur(),
            // Fenster der Breite span, in dem der Zeitpunkt t beim Anteil f der Breite steht (0 = links)
            win(t, f, span) {
                const min = clamp(t - f * span, x0, x1 - span)
                return [min, min + span]
            },
            // enger als minSpan nur, wenn es schon so eng ist (z. B. mit der Maus gezogen)
            zoomed: (span, k) => clamp(span * k, Math.min(minSpan, span), full),
            // hoechstens einmal je Bild neu zeichnen (alle Diagramme folgen)
            queue(w) {
                want = w
                raf ||= requestAnimationFrame(() => {
                    raf = 0
                    if (!ok()) return
                    const [min, max] = cur()
                    if (want[0] !== min || want[1] !== max) setX(want[0], want[1])
                })
            },
            // um f Fensterbreiten verschieben (negativ = frueher)
            shift(f) {
                const [min, max] = nav.view()
                nav.queue(nav.win(min + f * (max - min), 0, Math.min(max - min, full)))
            },
            // Zeitraum mal k (< 1 = hinein), der Zeitpunkt beim Anteil f der Breite bleibt stehen
            zoom(k, f = 0.5) {
                const [min, max] = nav.view()
                nav.queue(nav.win(min + f * (max - min), f, nav.zoomed(max - min, k)))
            },
            all: () => nav.queue([x0, x1]),
        }
        return nav
    }

    // Zeitraum als Text; am selben Tag steht das Datum nur einmal
    function rangeText(min, max, tm) {
        const a = parts(min, tm), b = parts(max, tm)
        // so kurz wie eindeutig (passt auch am Handy in eine Zeile): Sekunden nur unter einer Stunde, gleicher Tag ->
        // Datum einmal, gleiches Jahr -> Jahr einmal
        const sec = max - min < 3600
        const de = locale === 'de-DE'
        const day = (g, year) => de ? `${p2(g[2])}.${p2(g[1])}.${year ? g[0] : ''}` : `${year ? g[0] + '-' : ''}${p2(g[1])}-${p2(g[2])}`
        const time = g => `${p2(g[3])}:${p2(g[4])}${sec ? ':' + p2(g[5]) : ''}`
        if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) return `${day(a, true)} ${time(a)} \u2013 ${time(b)}`
        const sameYear = a[0] === b[0]
        return `${day(a, !sameYear || !de)} ${time(a)} \u2013 ${day(b, !sameYear || de)} ${time(b)}`
    }

    // Marken der Uebersicht: [{ t, label }] in runden Schritten (Stunden, Tage, Monate, Jahre), hoechstens n Stueck
    function ovTicks(x0, x1, n, tm) {
        const span = x1 - x0
        const de = locale === 'de-DE'
        const step = [3600, 3 * 3600, 6 * 3600, 12 * 3600, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 91 * DAY, 182 * DAY, 365 * DAY]
            .find(v => span / v <= Math.max(1, n)) ?? Math.ceil(span / (365 * DAY) / Math.max(1, n)) * 365 * DAY
        const res = []
        if (step >= 30 * DAY) { // Monatsanfaenge in der Anzeige-Zeitzone, jeder k-te Monat
            const k = Math.round(step / (30 * DAY))
            const g = parts(x0, tm)
            for (let y = g[0], m = Math.floor((g[1] - 1) / k) * k; ; m += k) {
                const ms = tm.utc ? Date.UTC(y, m, 1) : new Date(y, m, 1).getTime()
                const tt = ms / 1000
                if (tt > x1) break
                if (tt < x0) continue
                const p = parts(tt, tm)
                res.push({ t: tt, label: k >= 12 ? String(p[0]) : t.months[p[1] - 1] + (p[1] === 1 || !res.length ? ' ' + p[0] : '') })
            }
            return res
        }
        // Vielfache des Schritts ab Mitternacht der Anzeige-Zeitzone
        const off = tm.utc ? 0 : -new Date(x0 * 1000).getTimezoneOffset() * 60
        for (let tt = Math.ceil((x0 + off) / step) * step - off; tt <= x1; tt += step) {
            const p = parts(tt, tm)
            const day = de ? `${p[2]}.${p[1]}.` : `${p[1]}/${p[2]}`
            res.push({ t: tt, label: step >= DAY || (p[3] === 0 && p[4] === 0) ? day : `${p2(p[3])}:${p2(p[4])}` })
        }
        return res
    }

    /* Uebersicht: schmale Leiste ueber den GANZEN Zeitraum der Daten mit dem gezeigten Fenster (wie der Navigator in
     * Boersen-/Zeitreihen-Diagrammen). Man sieht, wo man ist, und greift direkt zu: Fenster ziehen = verschieben,
     * Raender ziehen = Zeitraum aendern, daneben ziehen = neuer Zeitraum, daneben klicken = dorthin, Doppelklick =
     * alles; Tastatur: Pfeile, + / -, Pos1 / Ende, 0. Die Kurven sind die ersten Messkanaele, jede auf ihren eigenen
     * Wertebereich gestreckt (es geht um den Verlauf, nicht um Werte). box: .lv-ov, xs: Zeiten (wie in den Diagrammen)
     * -> { update(min, max), destroy() } */
    function makeOverview(box, xs, s, tm, nav) {
        const track = box.querySelector('.lv-ov-track'), can = track.querySelector('canvas')
        const winEl = track.querySelector('.lv-ov-win')
        const capR = box.querySelector('.lv-ov-range'), capD = box.querySelector('.lv-ov-dur')
        const { x0, x1, full } = nav
        const meas = s.channels.filter(c => !c.hk)
        const chans = (meas.length ? meas : s.channels).slice(0, OV_CHANS)
        const ext = chans.map(c => {
            let lo = Infinity, hi = -Infinity
            for (const v of c.data) if (typeof v === 'number') { if (v < lo) lo = v; if (v > hi) hi = v }
            return [lo, hi]
        })
        const draw = () => {
            const W = track.clientWidth, H = track.clientHeight
            if (!W || !H) return
            const dpr = devicePixelRatio || 1
            can.width = Math.round(W * dpr)
            can.height = Math.round(H * dpr)
            const ctx = can.getContext('2d')
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
            ctx.clearRect(0, 0, W, H)
            const muted = cssVar('--lv-muted', '#8a8d91')
            const px = v => (v - x0) / full * (W - 1)
            // Zeitmarken: Strich ueber die Hoehe, Text unten
            const labH = 11, top = 3, plotH = Math.max(4, H - labH - top - 3)
            ctx.font = `10px ${getComputedStyle(el).fontFamily || 'sans-serif'}`
            ctx.textBaseline = 'bottom'
            ctx.fillStyle = muted
            ctx.strokeStyle = cssVar('--lv-grid', '#e6e7e8')
            ctx.lineWidth = 1
            let free = 0 // bis hier reicht der vorige Text
            for (const tk of ovTicks(x0, x1, Math.floor(W / 80), tm)) {
                const x = Math.round(px(tk.t)) + 0.5
                ctx.beginPath()
                ctx.moveTo(x, 0)
                ctx.lineTo(x, H)
                ctx.stroke()
                const w = ctx.measureText(tk.label).width
                if (x + 3 < free || x + 3 + w > W) continue
                ctx.fillText(tk.label, x + 3, H - 1)
                free = x + 3 + w + 8
            }
            // Kurven: je Pixelspalte nur Min/Max, an Luecken abgesetzt (wie gapPaths)
            ctx.strokeStyle = muted
            ctx.globalAlpha = chans.length > 1 ? 0.6 : 0.85
            chans.forEach((c, k) => {
                const [lo, hi] = ext[k]
                if (!(hi >= lo)) return
                const sy = v => top + (hi > lo ? 1 - (v - lo) / (hi - lo) : 0.5) * plotH
                ctx.beginPath()
                let pen = false, col = -1, cLo = 0, cHi = 0, cLast = 0
                const flush = () => {
                    if (col < 0 || cLo === cHi) return
                    ctx.lineTo(col + 0.5, cLo)
                    ctx.lineTo(col + 0.5, cHi)
                    ctx.lineTo(col + 0.5, cLast)
                }
                for (let i = 0; i < xs.length; i++) {
                    const v = c.data[i]
                    if (v === undefined) continue
                    if (v === null) { flush(); col = -1; pen = false; continue }
                    const x = Math.round(px(xs[i])), y = sy(v)
                    if (pen && x === col) {
                        if (y < cLo) cLo = y
                        if (y > cHi) cHi = y
                        cLast = y
                        continue
                    }
                    flush()
                    if (pen) ctx.lineTo(x + 0.5, y)
                    else ctx.moveTo(x + 0.5, y)
                    pen = true
                    col = x
                    cLo = cHi = cLast = y
                }
                flush()
                ctx.stroke()
            })
            ctx.globalAlpha = 1
        }
        const sizeObs = typeof ResizeObserver === 'function' ? new ResizeObserver(draw) : null
        sizeObs?.observe(track)
        draw()

        // ---------- Zugriff: eine Stelle wertet aus, was unter dem Zeiger liegt (Rand, Fenster, daneben) ----------
        const HIT = 10 // Griffbreite der Raender (px)
        const posOf = ev => ev.clientX - track.getBoundingClientRect().left
        const tAt = p => x0 + clamp(p / (track.clientWidth || 1), 0, 1) * full
        const modeAt = p => {
            const tr = track.getBoundingClientRect(), wr = winEl.getBoundingClientRect()
            const p0 = wr.left - tr.left, p1 = wr.right - tr.left
            if (p1 - p0 >= 3 * HIT) { // breites Fenster: Griffe innen und aussen am Rand
                if (Math.abs(p - p0) <= HIT) return 'l'
                if (Math.abs(p - p1) <= HIT) return 'r'
            } else { // schmales Fenster: innen verschieben, Griffe nur aussen
                if (p < p0 && p >= p0 - HIT) return 'l'
                if (p > p1 && p <= p1 + HIT) return 'r'
            }
            // zeigt das Fenster alles, gibt es nichts zu verschieben: Ziehen waehlt einen neuen Zeitraum
            return p >= p0 && p <= p1 && !winEl.classList.contains('lv-ov-full') ? 'move' : 'new'
        }
        let drag = null
        track.addEventListener('pointerdown', ev => {
            if (ev.pointerType === 'mouse' && ev.button !== 0) return
            const p = posOf(ev), [a, b] = nav.view()
            drag = { id: ev.pointerId, mode: modeAt(p), p, a, b, t: tAt(p), moved: false }
            track.setPointerCapture?.(ev.pointerId)
            track.dataset.drag = drag.mode
        })
        track.addEventListener('pointermove', ev => {
            const p = posOf(ev)
            if (!drag) {
                if (ev.pointerType === 'mouse') track.dataset.cur = modeAt(p)
                return
            }
            if (ev.pointerId !== drag.id) return
            const dx = p - drag.p
            if (!drag.moved && Math.abs(dx) < 3) return // Klick/Tippen, noch kein Ziehen
            drag.moved = true
            const dt = dx / (track.clientWidth || 1) * full, { a, b } = drag
            const least = Math.min(nav.minSpan, b - a)
            if (drag.mode === 'move') nav.queue(nav.win(a + dt, 0, Math.min(b - a, full)))
            else if (drag.mode === 'l') nav.queue([clamp(a + dt, x0, b - least), b])
            else if (drag.mode === 'r') nav.queue([a, clamp(b + dt, a + least, x1)])
            else {
                const t2 = tAt(p)
                nav.queue(nav.win(Math.min(drag.t, t2), 0, clamp(Math.abs(t2 - drag.t), nav.minSpan, full)))
            }
        })
        const end = ev => {
            if (!drag || ev.pointerId !== drag.id) return
            const d = drag
            drag = null
            delete track.dataset.drag
            // Klick neben das Fenster: Fenster dorthin (Mitte auf den Klick)
            if (ev.type === 'pointerup' && !d.moved && d.mode === 'new') nav.queue(nav.win(d.t, 0.5, Math.min(d.b - d.a, full)))
        }
        track.addEventListener('pointerup', end)
        track.addEventListener('pointercancel', end)
        track.addEventListener('dblclick', () => nav.all())
        // Mausrad auf der Leiste = zoomen (ohne Strg: die Leiste selbst hat nichts zu rollen). Liegt der Zeiger im
        // Fenster, bleibt der Zeitpunkt unter ihm stehen, sonst die Mitte des Fensters
        track.addEventListener('wheel', ev => {
            if (!ev.deltaY || ev.ctrlKey) return // Strg + Rad: Zoom des Browsers
            ev.preventDefault()
            const [min, max] = nav.view(), span = max - min, t = tAt(posOf(ev))
            const f = span > 0 && t >= min && t <= max ? (t - min) / span : 0.5
            nav.queue(nav.win(min + f * span, f, nav.zoomed(span, wheelFactor(ev))))
        }, { passive: false })
        track.addEventListener('keydown', ev => {
            const k = ev.key
            if (k === 'ArrowLeft' || k === 'ArrowRight') nav.shift((k === 'ArrowLeft' ? -1 : 1) * (ev.shiftKey ? 1 : 0.1))
            else if (k === '+' || k === 'ArrowUp') nav.zoom(0.5)
            else if (k === '-' || k === 'ArrowDown') nav.zoom(2)
            else if (k === 'Home') nav.shift(-1e9)
            else if (k === 'End') nav.shift(1e9)
            else if (k === '0') nav.all()
            else return
            ev.preventDefault()
        })
        box.querySelectorAll('.lv-ov-step').forEach(b => b.addEventListener('click', () => nav.shift(Number(b.dataset.step))))

        return {
            update(min, max) {
                const a = clamp(min, x0, x1), b = clamp(max, x0, x1)
                // schmal bleibt das Fenster 8 px breit (CSS) und darf dabei rechts nicht aus der Leiste laufen
                winEl.style.left = `min(${(a - x0) / full * 100}%, calc(100% - 8px))`
                winEl.style.width = `${Math.max(0, b - a) / full * 100}%`
                winEl.classList.toggle('lv-ov-full', a <= x0 && b >= x1)
                winEl.classList.toggle('lv-ov-slim', (b - a) / full * track.clientWidth < 26) // zu schmal fuer Griffe
                capR.textContent = rangeText(min, max, tm)
                capD.textContent = spanText(max - min)
                track.setAttribute('aria-valuenow', String(Math.round(((a + b) / 2 - x0) / full * 100)))
                track.setAttribute('aria-valuetext', `${capR.textContent} (${capD.textContent})`)
                const eps = Math.max(1, full * 1e-6)
                box.querySelector('[data-step="-1"]').disabled = min <= x0 + eps
                box.querySelector('[data-step="1"]').disabled = max >= x1 - eps
            },
            destroy: () => sizeObs?.disconnect(),
        }
    }

    /* Mit der Maus im Diagramm ziehen = zoomen.
     *   y fest (Schalter "Fest" = Standard, Feld oder Leiste): es wird sofort ein Rechteck aufgezogen, Zeit UND Werte.
     *   Bleibt es in einer Richtung unter RECT_MIN px (gerade gezogen, die Hand zittert), aendert sich nur die andere.
     *   y automatisch: nur die Zeit (Streifen ueber die ganze Hoehe), y passt sich danach selbst an.
     * Die Auswahl zeichnet uPlot (cursor.drag, y je nach Zustand ein/aus), ausgewertet wird sie hier: uPlot selbst
     * wuerde y als einmalige Zahlen setzen, an den festen Grenzen (st.yr) vorbei, und in den anderen Diagrammen
     * (gekoppelte Auswahl) deren y-Bereich festhalten, statt ihn dem neuen Zeitraum folgen zu lassen.
     * Ueber den Rand hinaus gezogen folgt die Auswahl weiter dem Zeiger (am Rand begrenzt), siehe onMove. */
    function bindRect(u, nav, y) {
        const mode = () => { u.cursor.drag.y = !y.auto() }
        y.onShow(mode)
        mode()
        let down = false, outside = false, relay = false
        u.over.addEventListener('mousedown', ev => { if (ev.button === 0) { down = true; outside = false } })
        // uPlot hoert nur auf der Diagrammflaeche: knapp ueber den Rand gezogen (Achse, Kanalliste, daneben) bliebe die
        // Auswahl stehen und liesse sich nicht mehr aendern, beim Verlassen spraenge sie ausserdem an den Rand. Die
        // Bewegung ausserhalb deshalb selbst an uPlot weiterreichen, auf die Flaeche begrenzt
        const onMove = ev => {
            if (!down || relay || !(ev.buttons & 1)) return
            outside = !u.over.contains(ev.target)
            if (!outside) return // innerhalb bekommt uPlot die Bewegung selbst
            const r = u.over.getBoundingClientRect()
            relay = true
            // movement != 0: uPlot uebergeht beim Ziehen Bewegungen ohne Weg
            u.over.dispatchEvent(new MouseEvent('mousemove', { clientX: clamp(ev.clientX, r.left, r.right),
                clientY: clamp(ev.clientY, r.top, r.bottom), movementX: ev.movementX || 1, movementY: ev.movementY,
                buttons: ev.buttons }))
            relay = false
        }
        document.addEventListener('mousemove', onMove, true)
        // Doppelklick zoomt immer ganz heraus: die Zeit setzt uPlot zurueck, hier der Wertebereich
        u.over.addEventListener('dblclick', y.reset)
        // in der Capture-Phase: vor uPlot, das beim Loslassen vergisst, in welche Richtungen gezogen wurde
        const onUp = () => {
            if (!down) return
            down = false
            const left0 = outside
            outside = false
            const d = u.cursor.drag, { left, top, width, height } = u.select
            const least = d._y ? RECT_MIN : 3 // Streifen (nur Zeit): wie bisher ab 3 px
            const xr = d._x && width >= least ? [u.posToVal(left, 'x'), u.posToVal(left + width, 'x')] : null
            let yr = d._y && height >= least ? [u.posToVal(top + height, 'y'), u.posToVal(top, 'y')] : null
            if (yr) { // auf runde Zahlen, etwa ein Pixel genau
                const raw = (u.scales.y.max - u.scales.y.min) / (u.over.clientHeight || 1)
                yr = [roundTo(yr[0], raw), roundTo(yr[1], raw)]
            }
            setTimeout(() => { // nach uPlot, das die Auswahl beim Loslassen noch einmal setzt
                if (!st.plots.includes(u)) return
                for (const p of st.plots) p.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false)
                // ausserhalb losgelassen: der weitergereichte Cursor stuende sonst am Rand, bis die Maus wiederkommt
                if (left0) u.over.dispatchEvent(new MouseEvent('mouseleave'))
                if (yr && yr[1] > yr[0]) y.setFixed({ min: yr[0], max: yr[1] })
                if (xr && xr[1] > xr[0]) nav.queue(xr)
            }, 0)
        }
        document.addEventListener('mouseup', onUp, true)
        return {
            destroy() {
                document.removeEventListener('mouseup', onUp, true)
                document.removeEventListener('mousemove', onMove, true)
            },
        }
    }

    /* Leiste fuer die y-Achse eines Diagramms, Gegenstueck zur Uebersicht ueber die Zeit: senkrecht rechts am Diagramm,
     * zeigt, wo die Werte der eingeschalteten Kanaele liegen (Haeufigkeit), und als Fenster den gezeigten Bereich.
     * Steht der Schalter auf Auto und ist nichts verstellt, ist der Bereich automatisch (Fenster gestrichelt, folgt Zoom
     * und Kanalauswahl).
     *   Fenster ziehen = verschieben, Raender ziehen = y max / y min, daneben ziehen = neuer Bereich,
     *   daneben klicken = dorthin, Doppelklick = Bereich neu aus den sichtbaren Werten (Schalter Auto: wieder
     *   automatisch, Fest: bleibt dann stehen). Tastatur: Pfeile, + -, 0 = wie Doppelklick.
     * Die Grenzen landen in denselben festen Werten wie die Felder y min / y max (y: Rueckgabe von bindYRange).
     * Finger: nur das Fenster nimmt die Bewegung (CSS touch-action), daneben scrollt wie gewohnt die Seite. */
    function makeYBar(track, u, g, y) {
        const can = track.querySelector('canvas'), winEl = track.querySelector('.lv-yb-win')
        const chans = g.channels
        let lo = Infinity, hi = -Infinity
        for (const c of chans) for (const v of c.data) if (typeof v === 'number') { if (v < lo) lo = v; if (v > hi) hi = v }
        const r = hi >= lo ? niceRange(lo, hi) : null
        if (!r) { // keine Zahlen: Platz behalten (Zeitachsen bleiben untereinander), nichts zu bedienen
            track.classList.add('lv-yb-none')
            track.tabIndex = -1
            return { destroy() {} }
        }
        // Grundbereich der Leiste: alle Werte des Diagramms mit halber Spanne Luft, bei nur positiven (negativen)
        // Werten nicht ueber 0 hinaus. Eingegebene Grenzen ausserhalb erweitern ihn (d0/d1)
        const pad = (r[1] - r[0]) / 2
        const base0 = lo >= 0 ? Math.max(0, r[0] - pad) : r[0] - pad
        const base1 = hi <= 0 ? Math.min(0, r[1] + pad) : r[1] + pad
        let d0 = base0, d1 = base1
        const BINS = 240, bw = (base1 - base0) / BINS
        const hist = new Map() // Kanal -> Haeufigkeit je Wertestufe (erst bei Bedarf gezaehlt)
        const histOf = c => {
            let h = hist.get(c)
            if (!h) {
                h = new Uint32Array(BINS)
                for (const v of c.data) if (typeof v === 'number') h[Math.min(BINS - 1, Math.max(0, Math.floor((v - base0) / bw)))]++
                hist.set(c, h)
            }
            return h
        }
        const shown = () => chans.map((c, i) => u.series[i + 1].show ? 1 : 0).join('')
        let sig = ''
        const draw = () => {
            const W = track.clientWidth, H = track.clientHeight
            if (!W || !H) return
            const dpr = devicePixelRatio || 1
            can.width = Math.round(W * dpr)
            can.height = Math.round(H * dpr)
            const ctx = can.getContext('2d')
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
            ctx.clearRect(0, 0, W, H)
            const py = v => (d1 - v) / (d1 - d0) * H
            sig = shown()
            const tot = new Float64Array(BINS)
            let top = 0
            chans.forEach((c, i) => {
                if (sig[i] !== '1') return
                const h = histOf(c)
                for (let k = 0; k < BINS; k++) tot[k] += h[k]
            })
            for (let k = 0; k < BINS; k++) if (tot[k] > top) top = tot[k]
            ctx.fillStyle = cssVar('--lv-muted', '#8a8d91')
            ctx.globalAlpha = 0.6
            for (let k = 0; k < BINS; k++) {
                if (!tot[k]) continue
                const y1 = py(base0 + k * bw), y0 = py(base0 + (k + 1) * bw)
                ctx.fillRect(0, y0, Math.max(1.5, W * Math.sqrt(tot[k] / top)), Math.max(1, y1 - y0))
            }
            ctx.globalAlpha = 1
            if (d0 < 0 && d1 > 0) { // Nulllinie
                ctx.fillStyle = cssVar('--lv-fg', '#3e3d40')
                ctx.fillRect(0, Math.round(py(0)), W, 1)
            }
        }
        // Leiste so hoch wie die Zeichenflaeche des Diagramms (ohne Zeitachse) und auf gleicher Hoehe
        const place = () => {
            track.style.marginTop = `${u.over.offsetTop}px`
            track.style.height = `${u.over.offsetHeight}px`
        }
        const nf = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 })
        let drag = null, raf = 0, want = null, dead = false
        const update = () => {
            const min = u.scales.y.min, max = u.scales.y.max
            if (min == null || max == null) return
            const fix = y.fixed()
            if (!drag) { // beim Ziehen bleibt der Bereich der Leiste stehen, sonst wandert sie unter dem Zeiger weg
                const n0 = Math.min(base0, min), n1 = Math.max(base1, max)
                if (n0 !== d0 || n1 !== d1) { d0 = n0; d1 = n1; draw() }
            }
            const a = clamp(min, d0, d1), b = clamp(max, d0, d1)
            winEl.style.top = `min(${(d1 - b) / (d1 - d0) * 100}%, calc(100% - 8px))`
            winEl.style.height = `${(b - a) / (d1 - d0) * 100}%`
            const auto = fix.min == null && fix.max == null
            winEl.classList.toggle('lv-yb-auto', auto)
            track.setAttribute('aria-valuenow', String(Math.round(((a + b) / 2 - d0) / (d1 - d0) * 100)))
            track.setAttribute('aria-valuetext', `${nf.format(min)} – ${nf.format(max)}${auto ? ` (${t.auto})` : ''}`)
        }
        y.onShow(update)
        ;(u.hooks.setSeries ??= []).push(() => { if (shown() !== sig) draw() }) // Kanal ein/aus (nicht: nur hervorgehoben)
        // nach einer Groessenaenderung erst im naechsten Bild: sie kommt aus dem ResizeObserver des Viewers, und solange
        // das CSS noch laedt, aendert die Hoehe der Leiste die des Containers (Browser meldet sonst eine Schleife)
        let placeRaf = 0
        ;(u.hooks.setSize ??= []).push(() => {
            if (!placeRaf) placeRaf = requestAnimationFrame(() => { placeRaf = 0; if (!dead) place() })
        })
        const sizeObs = typeof ResizeObserver === 'function' ? new ResizeObserver(draw) : null
        sizeObs?.observe(track)
        place()
        draw()
        update()

        // ---------- Zugriff ----------
        const HIT = 8 // Griffhoehe der Raender (px)
        const hOf = () => track.clientHeight || 1
        const posOf = ev => ev.clientY - track.getBoundingClientRect().top
        const vAt = p => d1 - clamp(p / hOf(), 0, 1) * (d1 - d0)
        // gezogene Werte auf runde Zahlen (1, 2, 5 x 10^n, etwa ein Pixel): die Felder zeigen sonst 13,4721
        const snap = v => roundTo(v, (d1 - d0) / hOf())
        const least = () => (d1 - d0) * 0.01
        const modeAt = p => {
            const tr = track.getBoundingClientRect(), wr = winEl.getBoundingClientRect()
            const p0 = wr.top - tr.top, p1 = wr.bottom - tr.top
            if (p1 - p0 >= 3 * HIT) { // hohes Fenster: Griffe innen und aussen am Rand
                if (Math.abs(p - p0) <= HIT) return 't'
                if (Math.abs(p - p1) <= HIT) return 'b'
            } else { // niedriges Fenster: innen verschieben, Griffe nur aussen
                if (p < p0 && p >= p0 - HIT) return 't'
                if (p > p1 && p <= p1 + HIT) return 'b'
            }
            return p >= p0 && p <= p1 ? 'move' : 'new'
        }
        // hoechstens einmal je Bild neu skalieren
        const queue = fix => {
            if (fix.min != null && fix.max != null && !(fix.max > fix.min)) return
            want = fix
            if (!raf) raf = requestAnimationFrame(() => {
                raf = 0
                if (!dead) y.setFixed(want)
            })
        }
        // Fenster mit der Spanne span, unteres Ende bei lo2 (bleibt in der Leiste)
        const winAt = (lo2, span) => {
            const s = Math.min(span, d1 - d0), a = snap(clamp(lo2, d0, d1 - s))
            return { min: a, max: Number((a + s).toPrecision(12)) }
        }
        track.addEventListener('pointerdown', ev => {
            if (ev.pointerType === 'mouse' && ev.button !== 0) return
            const p = posOf(ev)
            // Finger neben dem Fenster: die Bewegung gehoert dem Browser (Seite scrollt), hier zaehlt nur das Tippen
            const tapOnly = ev.pointerType !== 'mouse' && !winEl.contains(ev.target)
            drag = { id: ev.pointerId, mode: modeAt(p), p, a: u.scales.y.min, b: u.scales.y.max, v: vAt(p), moved: false, tapOnly }
            track.setPointerCapture?.(ev.pointerId)
            track.dataset.drag = drag.mode
        })
        track.addEventListener('pointermove', ev => {
            const p = posOf(ev)
            if (!drag) {
                if (ev.pointerType === 'mouse') track.dataset.cur = modeAt(p)
                return
            }
            if (ev.pointerId !== drag.id) return
            const dy = p - drag.p
            if (!drag.moved && Math.abs(dy) < 3) return // Klick/Tippen, noch kein Ziehen
            drag.moved = true
            if (drag.tapOnly) return
            const dv = -dy / hOf() * (d1 - d0), { a, b } = drag
            if (drag.mode === 'move') queue(winAt(a + dv, b - a))
            // ein Rand: nur diese Grenze wird fest, die andere bleibt, wie sie ist (auch automatisch)
            else if (drag.mode === 't') queue({ ...y.fixed(), max: snap(clamp(b + dv, a + least(), d1)) })
            else if (drag.mode === 'b') queue({ ...y.fixed(), min: snap(clamp(a + dv, d0, b - least())) })
            else {
                const v2 = vAt(p), lo2 = Math.min(drag.v, v2), hi2 = Math.max(drag.v, v2)
                if (hi2 - lo2 >= least()) queue({ min: snap(lo2), max: snap(hi2) })
            }
        })
        const end = ev => {
            if (!drag || ev.pointerId !== drag.id) return
            const d = drag
            drag = null
            delete track.dataset.drag
            // Klick neben das Fenster: Fenster dorthin (Mitte auf den Klick)
            if (ev.type === 'pointerup' && !d.moved && d.mode === 'new') queue(winAt(d.v - (d.b - d.a) / 2, d.b - d.a))
            else update() // Bereich der Leiste nachfuehren (stand beim Ziehen still)
        }
        track.addEventListener('pointerup', end)
        track.addEventListener('pointercancel', end)
        const auto = () => queue({ min: null, max: null })
        track.addEventListener('dblclick', auto)
        // Mausrad auf der Leiste = Wertebereich zoomen. Liegt der Zeiger im Fenster, bleibt der Wert unter ihm stehen,
        // sonst die Mitte. Mehrere Schritte in einem Bild bauen aufeinander auf (want). Runde Zahlen feiner als beim
        // Ziehen (1/200 der Spanne), sonst bliebe ein kleiner Schritt (Touchpad) nach dem Runden ohne Wirkung
        track.addEventListener('wheel', ev => {
            const cur = raf && want?.min != null && want?.max != null ? want : { min: u.scales.y.min, max: u.scales.y.max }
            const a = cur.min, b = cur.max
            if (!ev.deltaY || ev.ctrlKey || a == null || b == null || !(b > a)) return
            ev.preventDefault()
            const v = vAt(posOf(ev)), f = v >= a && v <= b ? (v - a) / (b - a) : 0.5
            const span = clamp((b - a) * wheelFactor(ev), Math.min(least(), b - a), Math.max(d1 - d0, b - a))
            // der Wert unter dem Zeiger bleibt stehen, das Fenster dabei in der Leiste
            const lo2 = clamp(a + f * (b - a) - f * span, Math.min(d0, a), Math.max(d1 - span, Math.min(d0, a)))
            const fine = x => roundTo(x, span / 200)
            queue({ min: fine(lo2), max: fine(lo2 + span) })
        }, { passive: false })
        track.addEventListener('keydown', ev => {
            const k = ev.key, a = u.scales.y.min, b = u.scales.y.max
            if (a == null || b == null) return
            if (k === 'ArrowUp' || k === 'ArrowDown') queue(winAt(a + (k === 'ArrowUp' ? 1 : -1) * (ev.shiftKey ? 1 : 0.1) * (b - a), b - a))
            else if (k === '+' || k === '-') {
                const span = clamp((b - a) * (k === '+' ? 0.5 : 2), least(), d1 - d0)
                const w = winAt((a + b) / 2 - span / 2, span)
                queue({ min: w.min, max: snap(w.max) })
            } else if (k === '0' || k === 'Escape') auto()
            else return
            ev.preventDefault()
        })
        return {
            destroy() {
                dead = true
                sizeObs?.disconnect()
            },
        }
    }

    function makePlot(g, xs, mount, tm, markers, theme, onRange, height) {
        const chans = g.channels
        const off = st.off.get(g.key)
        const nf = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 })
        const fg = cssVar('--lv-fg', theme === 'dark' ? '#d8dadd' : '#3e3d40')
        const grid = cssVar('--lv-grid', theme === 'dark' ? '#33373b' : '#e6e7e8')
        const names = { MMMM: t.months, MMM: t.months, WWWW: ['', '', '', '', '', '', ''], WWW: ['', '', '', '', '', '', ''] }
        const series = [{ label: t.timeZone }]
        let snap = null // eingerasteter Index (Cursor-Linie auf Messpunkt)
        chans.forEach((c, i) => series.push({
            label: seriesLabel(g, c),
            stroke: color(i),
            width: 1.5,
            spanGaps: false,
            paths: gapPaths,
            show: !off.has(c.ch),
            // Messpunkte, sobald sie mind. PT_SPACE px auseinander liegen (uPlot-Regel), Einzelwerte zwischen
            // Luecken immer
            points: { size: PT_SIZE, width: 1, space: PT_SPACE, stroke: color(i), fill: color(i),
                filter: (u, si, show) => show ? null : (c.isolated.length ? c.isolated : null) },
        }))
        const opts = {
            width: mount.clientWidth || 600,
            height,
            fmtDate: tpl => uPlot.fmtDate(tpl, names),
            cursor: {
                // scales: nur die Zeit koppeln - eine Auswahl in y gilt nur fuer das eigene Diagramm
                sync: { key: syncKey, scales: ['x', null] },
                // y schaltet bindRect ein, solange der y-Bereich fest ist; ausgewertet wird die Auswahl dort
                drag: { x: true, y: false, setScale: false },
                // Senkrechte Linie auf den naechsten Messpunkt setzen (nur im Diagramm unter der Maus; die anderen
                // bekommen ueber sync dieselbe Zeit)
                move: (u, left, top) => {
                    snap = null
                    if (st.hover !== u || left == null || left < 0) return [left, top]
                    snap = snapIdx(u, u.posToVal(left, 'x'))
                    return snap == null ? [left, top] : [u.valToPos(u.data[0][snap], 'x'), top]
                },
                // Index je Kanal: genau der eingerastete Zeitpunkt; ohne Wert dort kein Cursor-Punkt
                dataIdx: (u, si, ci) => {
                    const k = snap ?? ci
                    return si === 0 || typeof u.data[si][k] === 'number' ? k : null
                },
            },
            scales: { x: { time: true }, y: { range: yRangeFn(g.key) } },
            legend: { show: false }, // eigene Kanalliste links, Werte im schwebenden Feld
            series,
            axes: [
                { stroke: fg, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid }, values: axisStamps(), size: 46 },
                ...yAxes(fg, grid, nf),
            ],
            hooks: {
                setScale: [(u, key) => {
                    if (key !== 'x' || st.syncing) return
                    st.syncing = true
                    const { min, max } = u.scales.x
                    for (const p of st.plots) if (p !== u) p.setScale('x', { min, max })
                    st.syncing = false
                    onRange(min, max)
                }],
                setCursor: [u => updateTip(u, tm, nf)],
                draw: [u => drawMarks(u, chans, markers, tm)],
            },
        }
        if (tm.utc) opts.tzDate = ts => uPlot.tzDate(new Date(ts * 1e3), 'Etc/UTC')
        const u = new uPlot(opts, [xs, ...chans.map(c => c.data)], mount)
        const tip = document.createElement('div')
        tip.className = 'lv-tip'
        tip.hidden = true
        u.over.appendChild(tip)
        st.tips.set(u, tip)
        u.over.addEventListener('mouseenter', () => { st.hover = u })
        u.over.addEventListener('mouseleave', () => { if (st.hover === u) st.hover = null; tip.hidden = true })
        return u
    }

    // Markierungen: Reset = kurze Marke oben; Alarmgrenzen = waagerechte Linie in Kanalfarbe
    // (Linien fuer neue Parametersaetze bewusst nicht: wirkten unruhig, siehe Git-Historie)
    function drawMarks(u, chans, markers, tm) {
        const { ctx } = u
        const { left, top, width, height } = u.bbox
        const dpr = devicePixelRatio || 1
        ctx.save()
        ctx.lineWidth = dpr
        for (const m of markers) {
            const px = Math.round(u.valToPos(m.t + tm.shift, 'x', true))
            if (px < left || px > left + width) continue
            ctx.strokeStyle = m.color
            ctx.globalAlpha = 0.9
            ctx.beginPath()
            ctx.moveTo(px, top)
            ctx.lineTo(px, top + 7 * dpr)
            ctx.stroke()
        }
        ctx.globalAlpha = 1
        ctx.setLineDash([4 * dpr, 4 * dpr])
        chans.forEach((c, i) => {
            if (!u.series[i + 1].show) return
            for (const lim of [c.alarmHi, c.alarmLo]) {
                if (lim == null) continue
                const py = Math.round(u.valToPos(lim, 'y', true))
                if (py < top || py > top + height) continue
                ctx.strokeStyle = color(i)
                ctx.beginPath()
                ctx.moveTo(left, py)
                ctx.lineTo(left + width, py)
                ctx.stroke()
            }
        })
        ctx.restore()
    }

    // ---------- Kopf (beide Ansichten) ----------
    function headHtml(s, tm) {
        const ip = st.ip
        const name = ip?.name || st.edt.name || o.title || ''
        const facts = [`${fmtTime(s.stats.t0 + tm.shift, tm)} – ${fmtTime(s.stats.t1 + tm.shift, tm)}`,
            `${s.stats.rows} ${t.rows}`, `${s.channels.length} ${t.channels}`]
        if (ip?.period) facts.push(`${t.interval} ${durText(ip.period)}`)
        else if (s.stats.step) facts.push(`${t.intervalAuto} ${durText(s.stats.step)}`)
        if (s.sets.length > 1) facts.push(`${s.sets.length} ${t.sets}`)
        const notes = []
        if (s.stats.errors) notes.push(t.errors(s.stats.errors))
        if (s.stats.alarms) notes.push(t.alarms(s.stats.alarms))
        if (s.stats.invalidTime) notes.push(t.invalidTime(s.stats.invalidTime))
        if (st.ipError) notes.push('iparam: ' + st.ipError)
        let warnHtml = ''
        if (s.stats.warnings) {
            warnHtml = `<details class="lv-warn"><summary>${esc(t.warnings(s.stats.warnings))}</summary>`
                + `<ul>${st.edt.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>`
        }
        return `<div class="lv-head">
                <div class="lv-title">${esc(name)}${st.edt.mac ? ` <span class="lv-mac">${esc(st.edt.mac)}</span>` : ''}</div>
                <div class="lv-facts">${facts.map(esc).join(' · ')}</div>
                ${notes.length ? `<div class="lv-notes">${notes.map(esc).join(' · ')}</div>` : ''}${warnHtml}
            </div>`
    }

    // ---------- Diagramme ----------
    // Knopf je Diagramm in der Auswahl-Leiste (ein/aus)
    function chipHtml(g) {
        const label = g.all ? t.allChannels : g.bySdi ? sdiName(g) : g.hk ? g.channels.map(c => chanLabel(c)).join(', ') : (g.unit || t.noUnit)
        const info = g.hk ? (g.unit || t.noUnit) : t.nChannels(g.channels.length)
        const values = new Intl.NumberFormat(locale).format(g.channels.reduce((n, c) => n + c.count, 0))
        return `<button type="button" class="lv-chip" data-key="${esc(g.key)}" aria-pressed="${st.on.has(g.key)}"`
            + ` title="${esc(t.nValues(values))}"><span class="lv-chip-box" aria-hidden="true"></span>`
            + `<span class="lv-chip-name">${esc(label)}</span><small>${esc(info)}</small></button>`
    }

    // Kanalliste links am Diagramm: Kanal ein/aus (ohne Neuaufbau)
    function legendHtml(g) {
        const off = st.off.get(g.key)
        let html = g.channels.map((c, i) => `<li><button type="button" data-i="${i + 1}" aria-pressed="${!off.has(c.ch)}" title="${esc(t.soloTip)}">`
            + `<i style="background:${color(i)}"></i><span>${esc(seriesLabel(g, c))}</span></button></li>`).join('')
        if (g.channels.length > 3) {
            html = `<li class="lv-leg-all"><button type="button" data-all="1">${esc(t.selAll)}</button>`
                + `<button type="button" data-all="0">${esc(t.selNone)}</button></li>` + html
        }
        return `<ul class="lv-legend" aria-label="${esc(t.channels)}">${html}</ul>`
    }

    function bindLegend(ul, u, g) {
        const off = st.off.get(g.key)
        const set = (i, show) => {
            const c = g.channels[i - 1]
            if (show) off.delete(c.ch)
            else off.add(c.ch)
            ul.querySelector(`[data-i="${i}"]`).setAttribute('aria-pressed', String(show))
            if (u.series[i].show !== show) u.setSeries(i, { show })
        }
        // Maus ueber einem Eintrag: seine Kurve hervorheben, die anderen blasser. Ausgewertet wird an der ganzen Liste,
        // nicht je Eintrag: im Zwischenraum zwischen zwei Eintraegen bleibt die Hervorhebung stehen (sonst erscheinen
        // beim Ueberfahren von Kanal zu Kanal kurz wieder alle Kurven). Aufgehoben wird sie erst beim Verlassen der
        // Liste, ueber Alle / Keine und ueber einem ausgeschalteten Kanal.
        let hovI = 0 // Eintrag unter der Maus (0: keiner)
        let focI = 0 // hervorgehobene Kurve (0: keine)
        const focus = (i, force) => {
            if (i === focI && !force) return // z. B. Wechsel zwischen Farbfeld und Name desselben Eintrags
            focI = i
            u.setSeries(i || null, { focus: true }) // ohne Kanal: Hervorhebung aufheben
        }
        ul.addEventListener('pointerover', ev => {
            if (ev.pointerType !== 'mouse') return
            const b = ev.target.closest?.('button')
            if (!b || !ul.contains(b)) return // Zwischenraum: Stand behalten
            hovI = Number(b.dataset.i) || 0
            focus(hovI && u.series[hovI].show ? hovI : 0)
        })
        ul.addEventListener('pointerleave', () => {
            hovI = 0
            focus(0)
        })
        ul.querySelectorAll('[data-i]').forEach(b => {
            const i = Number(b.dataset.i)
            b.addEventListener('click', () => {
                set(i, !u.series[i].show)
                if (hovI === i) focus(u.series[i].show ? i : 0, true)
            })
            // Doppelklick: nur dieser Kanal; ist er schon der einzige, wieder alle. (Die zwei Klicks davor haben ihn
            // aus- und wieder eingeschaltet.)
            b.addEventListener('dblclick', () => {
                const only = u.series.every((sr, k) => k === 0 || sr.show === (k === i))
                u.batch(() => g.channels.forEach((c, k) => set(k + 1, only || k + 1 === i)))
            })
        })
        ul.querySelectorAll('[data-all]').forEach(b => b.addEventListener('click', () => {
            const show = b.dataset.all === '1'
            u.batch(() => g.channels.forEach((c, k) => set(k + 1, show)))
        }))
    }

    // Felder y min / y max im Kopf jedes Diagramms. Sie zeigen immer die Zahlen des aktuellen Bereichs, automatische
    // grau (Werte setzt bindYRange)
    function yRangeHtml() {
        const inp = (k, l) => `<label>${esc(l)} <input type="text" inputmode="decimal" data-y="${k}" placeholder="${esc(t.auto)}"`
            + ` autocomplete="off" spellcheck="false"></label>`
        return `<div class="lv-yr" role="group" aria-label="${esc(t.yRange)}" title="${esc(t.yRangeTip)}">`
            + `${inp('min', t.yMin)}${inp('max', t.yMax)}<span class="lv-seg lv-ymode" role="group" aria-label="${esc(t.yMode)}">`
            + `<button type="button" data-y="auto" aria-pressed="true" title="${esc(t.autoTip)}">${esc(t.yAuto)}</button>`
            + `<button type="button" data-y="fix" aria-pressed="false" title="${esc(t.fixTip)}">${esc(t.yFix)}</button></span></div>`
    }

    // Eingabe (Komma oder Punkt) -> Zahl, leer -> null, ungueltig -> NaN. Stehen beide Zeichen drin, ist das
    // hintere das Dezimalzeichen und das andere Tausendertrennung (1.000,5 und 1,000.5 -> 1000.5)
    function parseNum(v) {
        let x = v.replace(/\s/g, '')
        const c = x.lastIndexOf(','), d = x.lastIndexOf('.')
        if (c >= 0 && d >= 0) x = c > d ? x.replace(/\./g, '').replace(',', '.') : x.replace(/,/g, '')
        else x = x.replace(',', '.')
        if (x === '') return null
        return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(x) ? Number(x) : NaN
    }

    // Felder eines Diagramms (Gruppe key) binden. Sie zeigen immer den aktuellen Bereich. Automatische Grenzen (grau)
    // folgen Zoom und Kanal ein/aus; eine eingegebene Zahl bleibt fest (st.yr), leeres Feld oder 'auto' = wieder
    // automatisch. Schalter Auto | Fest (st.ym): mit "Fest" gibt es keinen automatischen Bereich - sind beide Grenzen
    // leer, haelt yRangeFn den naechsten berechneten Bereich fest
    function bindYRange(box, u, key) {
        if (!st.ym.has(key)) st.ym.set(key, st.yMode) // spaeteres Umschalten in einem anderen Diagramm aendert dieses nicht
        const isAuto = () => { const f = fixed(); return !yFix(key) && f.min == null && f.max == null }
        const ins = [...box.querySelectorAll('input[data-y]')]
        const nf = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 6 })
        const fixed = () => st.yr.get(key) ?? { min: null, max: null }
        // aktuellen Bereich eintragen (nach jedem Neuskalieren von y, auch durch Zoom oder Kanal ein/aus)
        const subs = [] // weitere Anzeigen desselben Bereichs (Leiste neben der Achse)
        const modeBtns = [...box.querySelectorAll('.lv-ymode button')] // Schalter Auto | Fest
        const show = () => {
            const fix = fixed(), cur = { min: u.scales.y.min ?? null, max: u.scales.y.max ?? null }
            st.ycur.set(key, cur)
            const auto = isAuto()
            for (const b of modeBtns) b.setAttribute('aria-pressed', String((b.dataset.y === 'auto') === auto))
            for (const f of subs) f()
            for (const i of ins) {
                const v = cur[i.dataset.y]
                i.value = i.dataset.shown = v == null ? '' : nf.format(v)
                i.classList.toggle('lv-auto', fix[i.dataset.y] == null)
                i.classList.remove('lv-bad')
            }
        }
        u.hooks.setScale.push((p, k) => { if (k === 'y') show() })
        const setFixed = fix => {
            st.yr.set(key, fix)
            // min/max null = neu skalieren, dabei bestimmt yRangeFn den Bereich. (Feste Zahlen hier wuerden uPlot
            // genau diesen Bereich setzen lassen, ohne yRangeFn aufzurufen.) batch: sofort, nicht erst nach diesem
            // Ereignis - haelt yRangeFn dabei den Bereich fest (Schalter Fest), zeigt show() das schon
            u.batch(() => u.setScale('y', { min: null, max: null }))
            show() // Farbe auch, wenn sich der Bereich nicht aendert (dann kein setScale-Hook)
        }
        // Schalter dieses Diagramms; die letzte Wahl gilt fuer neue Diagramme und wird gemerkt (naechstes Oeffnen)
        const setMode = m => {
            st.ym.set(key, m)
            if (st.yMode === m) return
            st.yMode = m
            storeYMode(m)
            o.onYMode?.(m)
        }
        // Ganz heraus (Doppelklick/-tipp ins Diagramm). Auto: wieder automatisch. Fest: Bereich aller Werte der
        // eingeschalteten Kanaele, bleibt stehen. Hier selbst berechnet: die Zeitachse ist beim Doppeltipp erst im
        // naechsten Bild zurueckgestellt, yRangeFn wuerde noch den Bereich des gezoomten Zeitraums festhalten
        const reset = () => {
            let r = null
            if (yFix(key)) {
                let lo = Infinity, hi = -Infinity
                for (let i = 1; i < u.series.length; i++) {
                    if (!u.series[i].show) continue
                    for (const v of u.data[i]) if (typeof v === 'number') { if (v < lo) lo = v; if (v > hi) hi = v }
                }
                if (hi >= lo) r = niceRange(lo, hi)
            }
            setFixed(r ? { min: r[0], max: r[1] } : { min: null, max: null })
        }
        const onEdit = inp => {
            // geaenderte Felder: dieses und noch rot markierte (ungueltige Eingabe von vorher, z. B. min >= max)
            const edited = ins.filter(i => i === inp || i.classList.contains('lv-bad'))
            // unveraendert (z. B. Enter im grauen Feld): bleibt automatisch, alte Fehlermarkierung weg
            if (edited.every(i => i.value.trim() === i.dataset.shown)) { show(); return }
            const fix = { ...fixed() }
            for (const i of edited) fix[i.dataset.y] = parseNum(i.value)
            const bad = ins.filter(i => Number.isNaN(fix[i.dataset.y]))
            if (!bad.length && fix.min != null && fix.max != null && fix.min >= fix.max) bad.push(...ins)
            for (const i of ins) i.classList.toggle('lv-bad', bad.includes(i))
            if (!bad.length) setFixed(fix)
        }
        ins.forEach(i => {
            i.addEventListener('change', () => onEdit(i))
            i.addEventListener('keydown', ev => { if (ev.key === 'Enter') onEdit(i) })
        })
        box.querySelector('button[data-y="auto"]').addEventListener('click', () => {
            setMode('auto')
            setFixed({ min: null, max: null })
        })
        // Fest: den gerade gezeigten Bereich festhalten (auch eine noch automatische Grenze)
        box.querySelector('button[data-y="fix"]').addEventListener('click', () => {
            setMode('fix')
            const min = u.scales.y.min, max = u.scales.y.max
            if (min != null && max != null && max > min) setFixed({ min, max })
            else show()
        })
        show()
        return { fixed, setFixed, reset, auto: isAuto, onShow: f => subs.push(f) }
    }

    function renderCharts(s, tm, theme) {
        const ip = st.ip
        const span = s.stats.t1 - s.stats.t0
        const timeOpts = []
        if (Number.isInteger(ip?.utcOffset)) timeOpts.push(['logger', t.loggerTime(offText(ip.utcOffset))])
        timeOpts.push(['utc', t.utc], ['local', t.localTime])
        const presets = timePresets(span, s.stats.step)
        const hasNav = span > 0 // ein einziger Zeitpunkt: nichts zu zoomen oder zu verschieben

        const groups = viewGroups(s)
        const layouts = layoutsOf(s), layout = curLayout(s)
        let selHtml = ''
        if (s.groups.length > 1 || layouts.length > 1) {
            const row = hk => {
                const gs = groups.filter(g => g.hk === hk)
                return gs.length ? `<div class="lv-sel-row"><span class="lv-sel-h">${esc(hk ? t.device : t.measurements)}</span>`
                    + gs.map(chipHtml).join('') + `</div>` : ''
            }
            const seg = (attr, v, pressed, l, tip = '') => `<button type="button" data-${attr}="${v}" aria-pressed="${pressed}"`
                + `${tip ? ` title="${esc(tip)}"` : ''}>${esc(l)}</button>`
            const segs = []
            // Darstellung der Messkanaele: Kombiniert / Nach Einheiten nur mit mehreren Einheiten, Nach SDI-12-Geraet
            // nur mit SDI-Adressen
            if (layouts.length > 1) {
                const name = { all: [t.layoutAll], unit: [t.layoutUnit], sdi: [t.layoutSdi, t.layoutSdiTip] }
                segs.push(`<div class="lv-seg" role="group" aria-label="${esc(t.layout)}">`
                    + layouts.map(l => seg('layout', l, layout === l, ...name[l])).join('') + `</div>`)
            }
            // Untereinander / Kacheln: nur, wenn ein Bereich (Messwerte oder Geraetewerte) mehrere Diagramme hat
            if (groups.filter(g => !g.hk).length > 1 || groups.filter(g => g.hk).length > 1) {
                segs.push(`<div class="lv-seg" role="group" aria-label="${esc(t.arrange)}">`
                    + seg('tiles', '0', !st.tiles, t.stacked, t.stackedTip) + seg('tiles', '1', st.tiles, t.tiles, t.tilesTip) + `</div>`)
            }
            const layoutRow = segs.length ? `<div class="lv-sel-row"><span class="lv-sel-h">${esc(t.layout)}</span>${segs.join('')}</div>` : ''
            selHtml = `<div class="lv-sel" role="group" aria-label="${esc(t.charts)}">${layoutRow}${row(false)}${row(true)}</div>`
        }

        // Zeitleiste: Schnellwahl (zeigt, was gerade gilt), Zoom, Von/Bis, Zeitzone. Schmal (Handy) sind Von/Bis und
        // Zeitzone hinter dem Knopf "Zeitraum" - der gezeigte Zeitraum steht ohnehin in der Uebersicht darunter
        const btn = (attr, v, label, tip, cls) => `<button type="button"${cls ? ` class="${cls}"` : ''} data-${attr}="${v}"`
            + `${tip ? ` title="${esc(tip)}" aria-label="${esc(tip)}"` : ' aria-pressed="false"'}>${esc(label)}</button>`
        el.innerHTML = headHtml(s, tm) + selHtml + `<div class="lv-bar${st.whenOpen ? ' lv-open' : ''}">
                <div class="lv-ranges" role="group" aria-label="${esc(t.period)}">${btn('span', 0, t.all)}${presets.map(d =>
                    btn('span', d, d % DAY ? t.hours(d / 3600) : t.days(d / DAY))).join('')}</div>
                ${hasNav ? `<div class="lv-zoom" role="group" aria-label="${esc(t.zoom)}">${btn('zoom', 2, '\u2212', t.zoomOut)}${
                    btn('zoom', 0.5, '+', t.zoomIn)}</div>` : ''}
<button type="button" class="lv-tipsw" aria-pressed="${st.tip}" title="${esc(t.tipTip)}">${esc(t.tipSwitch)}</button>
                <button type="button" class="lv-when" aria-expanded="${!!st.whenOpen}">${esc(t.period)}</button>
                <div class="lv-span">
                    <label>${esc(t.from)} <input type="datetime-local" class="lv-from" step="60"></label>
                    <label>${esc(t.to)} <input type="datetime-local" class="lv-to" step="60"></label>
                </div>
                <label class="lv-tz">${esc(t.timeZone)} <select>${timeOpts.map(([v, l]) =>
                    `<option value="${v}"${v === tm.mode ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
            </div>
            ${hasNav ? `<div class="lv-ov" role="group" aria-label="${esc(t.overview)}">
                ${btn('step', -1, '\u2039', t.earlier, 'lv-ov-step')}
                <div class="lv-ov-main">
                    <div class="lv-ov-cap" title="${esc(t.overviewTip)}"><span class="lv-ov-range"></span><span class="lv-ov-dur"></span></div>
                    <div class="lv-ov-track" tabindex="0" role="slider" aria-label="${esc(t.overview)}" aria-valuemin="0"
                        aria-valuemax="100"><canvas style="position:absolute;inset:0;width:100%;height:100%"></canvas><div class="lv-ov-win"><i></i><i></i></div></div>
                </div>
                ${btn('step', 1, '\u203a', t.later, 'lv-ov-step')}
            </div>` : ''}
            <div class="lv-panels"></div>`

        const fromEl = el.querySelector('.lv-from')
        const toEl = el.querySelector('.lv-to')
        const x0 = s.stats.t0 + tm.shift, x1 = s.stats.t1 + tm.shift
        const presetBtns = [...el.querySelectorAll('.lv-ranges [data-span]')]
        const zoomBtns = [...el.querySelectorAll('.lv-zoom [data-zoom]')]
        let ov = null // Uebersicht (unten angelegt, sobald xs feststeht)
        // Zoom/Knoepfe -> Von/Bis, Schnellwahl, Uebersicht und gemerkter Zeitraum
        const onRange = (min, max) => {
            if (st.building || min == null || max == null) return
            st.range = { min: min - tm.shift, max: max - tm.shift }
            const eps = Math.max(1, span * 1e-6), atStart = min <= x0 + eps, atEnd = max >= x1 - eps
            // Schnellwahl gedrueckt, wenn genau sie gilt: "Alles" bzw. die letzten n Tage/Stunden
            for (const b of presetBtns) {
                const d = Number(b.dataset.span)
                b.setAttribute('aria-pressed', String(d ? atEnd && Math.abs(max - min - d) <= eps : atStart && atEnd))
            }
            for (const b of zoomBtns) b.disabled = Number(b.dataset.zoom) > 1 ? atStart && atEnd : max - min <= lim.minSpan + eps
            ov?.update(min, max)
            // Felder zeigen ganze Minuten: Von ab-, Bis aufgerundet. Sonst schneidet das Aendern von "Von" die Werte
            // der letzten angebrochenen Minute ab (Bis wird dabei aus dem Feld gelesen)
            if (document.activeElement !== fromEl) fromEl.value = toInput(min, tm)
            if (document.activeElement !== toEl) toEl.value = toInput(Math.ceil(max / 60) * 60, tm)
            fromEl.classList.remove('lv-bad')
            toEl.classList.remove('lv-bad')
        }
        const setX = (min, max) => {
            if (st.plots.length) st.plots[0].setScale('x', { min, max }) // Hook uebertraegt auf alle
            else onRange(min, max) // kein Diagramm gewaehlt: Zeitraum trotzdem merken
        }
        // Fenster bleibt in den Daten, Zoomen bis auf wenige Messabstaende
        const lim = { x0, x1, minSpan: Math.min(x1 - x0, Math.max(10, 4 * (s.stats.step || 60))) }
        const gen = ++st.gen
        const nav = makeNav(x0, x1, lim.minSpan,
            () => st.range ? [st.range.min + tm.shift, st.range.max + tm.shift] : [x0, x1], setX, () => st.gen === gen)
        const applyInputs = () => {
            const a = fromInput(fromEl.value, tm), b = fromInput(toEl.value, tm)
            const ok = a !== null && b !== null && a < b
            fromEl.classList.toggle('lv-bad', !ok)
            toEl.classList.toggle('lv-bad', !ok)
            if (ok) setX(a, b)
        }
        fromEl.addEventListener('change', applyInputs)
        toEl.addEventListener('change', applyInputs)
        for (const b of presetBtns) b.addEventListener('click', () => {
            const d = Number(b.dataset.span)
            setX(d ? Math.max(x0, x1 - d) : x0, x1)
        })
        for (const b of zoomBtns) b.addEventListener('click', () => nav.zoom(Number(b.dataset.zoom)))
        const whenBtn = el.querySelector('.lv-when')
        whenBtn.addEventListener('click', () => {
            st.whenOpen = !st.whenOpen
            whenBtn.setAttribute('aria-expanded', String(st.whenOpen))
            whenBtn.parentElement.classList.toggle('lv-open', st.whenOpen)
        })
        el.querySelector('.lv-tz select').addEventListener('change', ev => { st.time = ev.target.value; render() })
        // Werte-Feld am Zeiger ein/aus: gilt sofort in allen Diagrammen, die Wahl wird gemerkt
        const tipBtn = el.querySelector('.lv-tipsw')
        tipBtn.addEventListener('click', () => {
            st.tip = !st.tip
            tipBtn.setAttribute('aria-pressed', String(st.tip))
            if (!st.tip) for (const tip of st.tips.values()) tip.hidden = true
            storeTip(st.tip)
            o.onTip?.(st.tip)
        })

        const markers = []
        const muted = cssVar('--lv-muted', '#8a8d91')
        for (const e of s.events) if (e.tag.startsWith('RESET')) markers.push({ t: e.t, color: muted })

        const xs = tm.shift ? s.x.map(v => v + tm.shift) : s.x
        const panels = el.querySelector('.lv-panels')
        if (hasNav) st.ov = ov = makeOverview(el.querySelector('.lv-ov'), xs, s, tm, nav)

        // Diagramme (neu) aufbauen, z. B. nach Ein-/Ausschalten in der Leiste; Zeitraum bleibt.
        // Je Bereich (Messwerte, Geraetewerte) ein Behaelter .lv-group; als Kacheln (.lv-tiles) nur, wenn der Bereich
        // mehrere Diagramme zeigt - ein einzelnes bleibt gross mit Kanalliste daneben
        const buildPanels = () => {
            destroyPlots()
            panels.innerHTML = ''
            const shown = groups.filter(g => st.on.has(g.key))
            const tiled = hk => st.tiles && shown.filter(g => g.hk === hk).length > 1
            let lastHk = null, box = null
            st.building = true
            const built = []
            for (const g of shown) {
                if (g.hk !== lastHk) {
                    const h = document.createElement('h3')
                    h.className = 'lv-section'
                    h.textContent = g.hk ? t.device : t.measurements
                    box = document.createElement('div')
                    box.className = 'lv-group' + (tiled(g.hk) ? ' lv-tiles' : '')
                    panels.append(h, box)
                    lastHk = g.hk
                }
                const height = plotHeight(g.hk, tiled(g.hk))
                const sec = document.createElement('section')
                sec.className = 'lv-panel' + (g.hk ? ' lv-panel-hk' : '')
                sec.style.setProperty('--lv-h', height + 'px')
                sec.innerHTML = `<div class="lv-ph"><h4>${groupTitle(g)}</h4>${yRangeHtml()}</div>`
                    // Kanalliste links, Diagramm, rechts die Leiste fuer die y-Achse (unter y min / y max im Kopf)
                    + `<div class="lv-body">${legendHtml(g)}<div class="lv-plot"></div>`
                    + `<div class="lv-yb" tabindex="0" role="slider" aria-orientation="vertical" aria-valuemin="0"`
                    + ` aria-valuemax="100" aria-label="${esc(t.yRange)}" title="${esc(t.yBarTip)}">`
                    + `<canvas style="position:absolute;inset:0;width:100%;height:100%"></canvas>`
                    + `<div class="lv-yb-win"><i></i><i></i></div></div></div>`
                box.appendChild(sec)
                built.push({ g, sec, height })
            }
            fitLegends(panels) // vor dem Aufbau der Diagramme: deren Breite haengt davon ab
            for (const { g, sec, height } of built) {
                const mount = sec.querySelector('.lv-plot')
                const u = makePlot(g, xs, mount, tm, markers, theme, onRange, height)
                st.plots.push(u)
                st.info.set(u, { hk: g.hk, tiled: tiled(g.hk), sec })
                ro?.observe(mount)
                bindLegend(sec.querySelector('.lv-legend'), u, g)
                const y = bindYRange(sec.querySelector('.lv-yr'), u, g.key)
                bindNav(u, nav, y.reset)
                st.ybars.push(makeYBar(sec.querySelector('.lv-yb'), u, g, y), bindRect(u, nav, y))
            }
            st.building = false
            if (!st.plots.length) panels.innerHTML = `<div class="lv-empty">${esc(t.noChart)}</div>`
            const r = st.range
            if (r) setX(r.min + tm.shift, r.max + tm.shift)
            else onRange(x0, x1)
        }

        el.querySelectorAll('.lv-seg [data-layout]').forEach(b => b.addEventListener('click', () => {
            if (layout === b.dataset.layout) return
            st.layout = b.dataset.layout
            o.onLayout?.(st.layout)
            render() // Zeitraum (st.range) bleibt
        }))
        // Untereinander / Kacheln: nur die Diagramme neu aufbauen (Zeitraum, y-Bereiche, Kanalauswahl bleiben)
        const tileBtns = el.querySelectorAll('.lv-seg [data-tiles]')
        tileBtns.forEach(b => b.addEventListener('click', () => {
            const on = b.dataset.tiles === '1'
            if (st.tiles === on) return
            st.tiles = on
            tileBtns.forEach(x => x.setAttribute('aria-pressed', String((x.dataset.tiles === '1') === on)))
            o.onTiles?.(on)
            buildPanels()
        }))
        el.querySelectorAll('.lv-chip').forEach(b => b.addEventListener('click', () => {
            const key = b.dataset.key
            const on = !st.on.has(key)
            if (on) st.on.add(key)
            else st.on.delete(key)
            b.setAttribute('aria-pressed', String(on))
            buildPanels()
        }))
        buildPanels()
    }

    function render() {
        if (cssWait) drawnEarly = true
        destroyPlots()
        st.ov?.destroy()
        st.ov = null
        st.gen++
        el.classList.toggle('lv-narrow', el.clientWidth < NARROW)
        stickyPad()
        vh = winH()
        vw = winW()
        t = texts(o.lang)
        locale = t === texts('de') ? 'de-DE' : 'en-GB'
        const theme = themeName()
        el.dataset.lvTheme = theme
        const s = st.series
        if (!s || !s.x.length) {
            el.innerHTML = `<div class="lv-empty">${esc(t.noData)}</div>`
            return
        }
        renderCharts(s, timeMode(), theme)
    }

    const api = {
        /* Daten setzen. edt: EDT-Text (Pflicht). iparam: Text, bereits geparstes Objekt oder null.
         * Ungueltiges iparam wird ignoriert (Hinweis in der Ansicht). Liefert das Ergebnis von buildSeries(). */
        setData({ edt, iparam = null, title } = {}) {
            if (title !== undefined) o.title = title
            st.edt = typeof edt === 'string' ? parseEdt(edt) : edt
            st.ip = null
            st.ipError = ''
            if (iparam) {
                try {
                    st.ip = typeof iparam === 'string' ? parseIparam(iparam) : iparam
                } catch (err) {
                    st.ipError = err.message
                }
            }
            st.series = buildSeries(st.edt, st.ip)
            st.sdi = sdiGroups(st.series).map(g => ({ ...g, bySdi: true, mixed: true }))
            // Vorauswahl: alle Messwert-Diagramme (gibt es keine: alle Diagramme), alle Kanaele sichtbar
            const groups = st.series.groups
            const meas = groups.filter(g => !g.hk)
            st.on = new Set((meas.length ? meas : groups).map(g => g.key))
            if (meas.length) st.on.add(ALL_KEY)
            for (const g of st.sdi) st.on.add(g.key)
            st.off = new Map([...groups, ...st.sdi].map(g => [g.key, new Set()]))
            st.off.set(ALL_KEY, new Set())
            st.range = null
            st.yr = new Map([[ALL_KEY, yInit()]]) // neue Daten: y-Bereiche neu berechnen (kombiniert: wie in den Optionen)
            st.ym = new Map() // und alle Schalter Auto | Fest wie zuletzt gewaehlt
            render()
            return st.series
        },
        /* Daten per URL laden (fetch). iparam optional; Fehler beim iparam werden nur angezeigt. */
        async loadUrls({ edt, iparam, title } = {}) {
            const get = async url => {
                const r = await fetch(url)
                if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`)
                return r.text()
            }
            const [e, ip] = await Promise.all([get(edt), iparam ? get(iparam).catch(err => ({ error: err })) : null])
            if (ip?.error) {
                const res = api.setData({ edt: e, title })
                st.ipError = ip.error.message
                render()
                return res
            }
            return api.setData({ edt: e, iparam: ip, title })
        },
        /* Dateien (FileList/Array) laden: Art wird am Inhalt erkannt ('@100' = iparam, sonst EDT). */
        async loadFiles(files, title) {
            const edts = []
            let iparam = null
            for (const f of files) {
                const text = await f.text()
                const kind = detectKind(text)
                if (kind === 'iparam') iparam = text
                else if (kind === 'edt') edts.push(text) // z. B. data.edt.old + data.edt
            }
            if (!edts.length) throw new Error('no EDT file')
            return api.setData({ edt: joinEdt(edts), iparam, title })
        },
        /* Optionen aendern (lang, theme, time, layout, tiles, tip, yMode, yMin, yMax, height, hkHeight) und neu zeichnen */
        setOptions(n = {}) {
            Object.assign(o, n)
            if (n.time !== undefined) st.time = n.time
            if (n.layout !== undefined) st.layout = normLayout(n.layout)
            if (n.tiles !== undefined) st.tiles = !!n.tiles
            if (n.tip !== undefined) st.tip = !!n.tip
            if (n.yMode !== undefined) { // gilt fuer alle Diagramme, deren Bereiche werden neu berechnet
                st.yMode = normYMode(n.yMode)
                st.ym = new Map()
                st.yr = new Map([[ALL_KEY, yInit()]])
            } else if (n.yMin !== undefined || n.yMax !== undefined) st.yr.set(ALL_KEY, yInit())
            render()
        },
        refresh: () => render(),
        destroy() {
            dead = true
            destroyPlots()
            st.ov?.destroy()
            st.gen++
            ro?.disconnect()
            mql?.removeEventListener?.('change', onScheme)
            if (typeof removeEventListener === 'function') removeEventListener('resize', onWinResize)
            if (hRaf) cancelAnimationFrame(hRaf)
            document.removeEventListener('pointerdown', onDocDown, true)
            el.innerHTML = ''
            el.classList.remove('lv')
        },
        get series() { return st.series },
        get layout() { return st.layout },
        get tiles() { return st.tiles },
        get tip() { return st.tip },
        get yMode() { return st.yMode },
        // y-Bereich des kombinierten Diagramms bzw. aller Diagramme { <Gruppen-Key>: { min, max } }: bei aufgebauten
        // Diagrammen der gezeigte Bereich, sonst die eingegebenen Grenzen (null = automatisch)
        get yRange() { return { ...(st.ycur.get(ALL_KEY) ?? st.yr.get(ALL_KEY) ?? { min: null, max: null }) } },
        get yRanges() {
            const keys = new Set([...st.yr.keys(), ...st.ycur.keys()])
            return Object.fromEntries([...keys].map(k => [k, { ...(st.ycur.get(k) ?? st.yr.get(k)) }]))
        },
    }
    return api
}

/* Inhalt einer Datei erkennen: 'iparam' (beginnt mit '@100'), 'sysparam' ('@200') oder 'edt' */
export function detectKind(text) {
    const first = stripBom(String(text)).trimStart().split(/\r?\n/, 1)[0].trim()
    if (first === '@100') return 'iparam'
    if (first === '@200') return 'sysparam'
    return 'edt'
}
