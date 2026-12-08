// node --test test/*.test.mjs  -  Parser-Tests mit den Beispielen aus der LTX-Doku (EDT-Dateiformat, Kap. 11)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseEdt, parseValue, joinEdt } from '../src/edt.js'
import { parseIparam } from '../src/iparam.js'
import { buildSeries, niceRange, findGaps, sdiGroups, timePresets } from '../src/series.js'

const EX1 = `<NEW>
<NT AUTO OK(6)>
<COOKIE 1569494503>
!U 0:oC 1:oC 2:oC 90:V_HK 91:oC_HK 92:rH_HK
!1591782000 0:15.74 1:15.77 2:15.72 90:5.89 91:17.3 92:82.6
!+600 0:15.74 1:15.77 2:15.73
!+600 0:15.74 1:15.77 2:15.73
!+600 0:15.73 1:15.75 2:15.72
!+600 0:15.73 1:15.75 2:15.72
!+600 0:15.74 1:15.75 2:15.73
!1591785600 0:15.74 1:15.76 2:15.73 90:5.89 91:17.4 92:83.3
!+600 0:15.73 1:15.75 2:15.72
!+600 0:15.75 1:15.77 2:15.72
!+600 0:15.75 1:15.77 2:SensorError
!+600 0:15.76 1:15.78 2:15.73
!+600 0:15.77 1:15.80 2:15.73
<NT AUTO OK(6)>
!1591789200 0:15.77 1:15.78 2:15.73 90:5.89 91:17.6 92:83.1
!+600 0:15.76 1:15.77 2:15.73
`
const EX2 = `<MAC: 83EA5ACE6C30B9CC>
<NAME: LTX6C30B9CC>
<NOWUTC: 15.03.2023 16:55:09>
<COOKIE 1678833613>
!U 0:uS/cm 90:V(Bat) 91:°C(int) 93:mAh(Bat)
!1678889595 0:573.00 90:3.525 91:19.2 93:0.65
$bwAtAEQOQAA
$bwA8AEQOwAA
`

test('EDT example 11.1: relative times, text errors, events', () => {
    const r = parseEdt(EX1)
    assert.equal(r.sets.length, 1)
    const rows = r.sets[0].rows
    assert.equal(rows.length, 14)
    assert.equal(rows[1].t, 1591782600)
    assert.equal(rows[9].v[2], 'SensorError')
    assert.deepEqual(r.events.map(e => e.tag + '@' + e.t), ['NEW@1591782000', 'NT AUTO OK(6)@1591782000', 'NT AUTO OK(6)@1591789200'])
    assert.equal(r.warnCnt, 0)
})

test('EDT example 11.2: Base64 payload with delta time', () => {
    const r = parseEdt(EX2)
    assert.equal(r.mac, '83EA5ACE6C30B9CC')
    const rows = r.sets[0].rows
    assert.equal(rows.length, 3)
    assert.equal(rows[1].t, 1678889595 + 45) // 15:14:00 UTC
    assert.equal(rows[1].v[0], '569')
    assert.equal(rows[2].t, 1678889595 + 105)
    assert.equal(rows[2].v[0], '571')
})

test('invalid logger time is skipped', () => {
    const r = parseEdt('!U 0:m\n!30 0:1\n!1700000000 0:2\n')
    assert.equal(r.invalidTime, 1)
    assert.equal(r.sets[0].rows.length, 1)
})

test('joinEdt: several files are joined oldest first, whatever the order of selection', () => {
    const old = '<COOKIE 1>\n!U 0:m\n!30 0:9\n!1700000000 0:1\n!+600 0:2\n' // erste Zeile: Uhr noch nicht gestellt
    const cur = '﻿<COOKIE 2>\n!U 0:cm\n!1700086400 0:100\n!+600 0:101\n'
    for (const files of [[cur, old], [old, cur]]) {
        const r = parseEdt(joinEdt(files))
        assert.deepEqual(r.sets.map(s => s.units[0]), ['m', 'cm'])
        assert.equal(r.warnCnt, 0)
        assert.equal(buildSeries(r).channels[0].unit, 'cm') // Einheit = zuletzt verwendete
    }
    // ohne absolute Zeit: bleibt hinter den Dateien mit Zeit, sonst Reihenfolge wie uebergeben
    assert.equal(joinEdt(['!+600 0:3\n', cur, '# x\n', old]), [old, cur, '!+600 0:3\n', '# x\n'].join('\n'))
    assert.equal(joinEdt([old]), old)
})

test('parseValue', () => {
    assert.deepEqual(parseValue('*12.5'), { num: 12.5, alarm: true, err: '' })
    assert.deepEqual(parseValue('NoReply'), { num: null, alarm: false, err: 'NoReply' })
})

test('series: gaps and HK spanning', () => {
    const edt = parseEdt('!U 0:m 90:V\n!1700000000 0:1 90:3.6\n!+600 0:2\n!+600 0:3\n!+6000 0:4 90:3.5\n!+600 0:NoReply\n')
    const s = buildSeries(edt, null)
    const c0 = s.channels.find(c => c.ch === 0)
    assert.equal(c0.step, 600)
    assert.ok(c0.data.includes(null)) // Pause von 6000 s und NoReply
    assert.equal(c0.errors, 1)
    assert.equal(s.groups.length, 2)
    assert.equal(s.groups[1].hk, true)
})

test('iparam: base block and channels incl. empty lines', () => {
    const ip = parseIparam('@100\n1700\n30\n31\n1000000000\nLTXAB284B80\n600\n0\n0\n3600\n0\n3600\n3\n31\n6\n1\n0\n-10\n0\n\n0\n@0\n5\n768\n\n0\nbar\n9\n0\n0.0\n1.0\n10.5\n-1\n60\n*1800 0MC\n')
    assert.equal(ip.period, 600)
    assert.equal(ip.utcOffset, 3600)
    assert.equal(ip.channels[0].unit, 'bar')
    assert.equal(ip.channels[0].alarm, true)
    assert.equal(ip.channels[0].alarmHi, 10.5)
    assert.deepEqual(ip.channels[0].sdi, { warmup: 1800, addr: '0', cmd: 'MC' })
    assert.throws(() => parseIparam('@200\n'))
})

test('iparam: cache channels take the SDI address of the sensor before them', () => {
    const base = '@100\n1700\n30\n31\n1000000000\nLTX\n600\n0\n0\n3600\n0\n3600\n3\n31\n6\n1\n0\n-10\n0\n\n0\n'
    const ch = (n, action, xb) => `@${n}\n${action}\n768\n\n0\nm\n9\n0\n0.0\n1.0\n\n\n60\n${xb}\n`
    // 0: Sensor SDI 0, 1: Cache, 2: ohne Aktion, 3: Cache, 4: Sensor SDI 5, 5: Cache
    const ip = parseIparam(base + ch(0, 1, '0M!') + ch(1, 3, '') + ch(2, 0, '') + ch(3, 3, '') + ch(4, 1, '*500 5MC') + ch(5, 3, ''))
    const c = ip.channels
    assert.equal(c[0].src, null)
    assert.equal(c[1].src, 0)
    assert.equal(c[1].srcSdi.addr, '0')
    assert.equal(c[2].src, null)
    assert.equal(c[3].srcSdi.addr, '0')
    assert.equal(c[5].src, 4)
    assert.equal(c[5].srcSdi.addr, '5')
})

test('series: gap reaches the next value although other channels have points in between', () => {
    const edt = parseEdt('!U 0:m 1:m\n!1700000000 0:1 1:1\n!+600 0:2 1:2\n!+600 0:3 1:3\n!+600 1:4\n!+600 1:5\n!+600 1:6\n!+600 0:4 1:7\n')
    const d = buildSeries(edt, null).channels.find(c => c.ch === 0).data
    // nach 0:3 bis vor 0:4 nur null (keine undefined), damit uPlot die Linie nicht durchzieht
    assert.deepEqual(d, [1, 2, 3, null, null, null, 4])
    // 10-min-Takt, Wert 5 einzeln zwischen zwei Pausen -> wird als Punkt markiert
    const s2 = buildSeries(parseEdt('!U 0:m\n!1700000000 0:1\n!+600 0:2\n!+600 0:3\n!+600 0:4\n!+6000 0:5\n!+6000 0:6\n!+600 0:7\n!+600 0:8\n!+600 0:9\n'), null)
    assert.deepEqual(s2.channels[0].isolated.map(i => s2.channels[0].data[i]), [5])
})

test('gaps: normal interval detected locally, interval change stays connected', async () => {
    const { findGaps } = await import('../src/series.js')
    const seq = (t0, step, n) => Array.from({ length: n }, (_, i) => t0 + i * step)
    // 10 min, dann 1 h (anderer Parametersatz): kein Aussetzer
    const a = [...seq(0, 600, 20), ...seq(600 * 19 + 3600, 3600, 20)]
    assert.deepEqual(findGaps(a), [])
    // 1 h, dann 1 min (Alarm-Intervall) und zurueck: kein Aussetzer
    const b = [...seq(0, 3600, 15), ...seq(3600 * 14 + 60, 60, 30), ...seq(3600 * 14 + 60 * 30 + 3600, 3600, 15)]
    assert.deepEqual(findGaps(b), [])
    // ein fehlender Wert (20 min bei 10 min) = Aussetzer, null-Punkt 10 min nach dem letzten Wert
    const c = [...seq(0, 600, 10), ...seq(600 * 11, 600, 10)]
    assert.deepEqual(findGaps(c), [{ i: 10, step: 600 }])
    // leichtes Zittern (+-20 %) bleibt verbunden
    const d = seq(0, 600, 30).map((v, i) => v + (i % 3 - 1) * 60)
    assert.deepEqual(findGaps(d), [])
})

test('niceRange: from 0 only if that costs at most a third of the height, otherwise tight', () => {
    assert.deepEqual(niceRange(15, 25), [14, 26]) // Temperatur: nicht ab 0 (frueher 0..30)
    assert.deepEqual(niceRange(22, 38), [20, 40]) // Bodenfeuchte
    assert.deepEqual(niceRange(380, 940), [300, 1000]) // Leitfaehigkeit
    assert.deepEqual(niceRange(41, 98), [30, 100]) // rel. Feuchte
    assert.deepEqual(niceRange(3.52, 4.18), [3.5, 4.2]) // Batterie
    assert.deepEqual(niceRange(1003.2, 1021.7), [1000, 1025]) // Luftdruck
    assert.deepEqual(niceRange(1000, 1010), [998, 1012])
    assert.deepEqual(niceRange(15.72, 15.8), [15.71, 15.81]) // kleine Schwankung
    assert.deepEqual(niceRange(0, 12.4), [0, 14]) // Niederschlag: ab 0
    assert.deepEqual(niceRange(8, 31), [0, 35]) // 8 <= 31/3: ab 0
    assert.deepEqual(niceRange(0.1, 0.3), [0, 0.35]) // genau ein Drittel (trotz Rundungsfehler), oben 3 % Rand
    assert.deepEqual(niceRange(0.2, 9.7), [0, 10])
    assert.deepEqual(niceRange(-5, 20), [-10, 25]) // negative Werte
    assert.deepEqual(niceRange(-95, -61), [-100, -55]) // nur negativ, eng
    assert.deepEqual(niceRange(-30, -25), [-31, -24])
    assert.deepEqual(niceRange(-30, -5), [-35, 0]) // nur negativ: bis 0
    assert.deepEqual(niceRange(-13, 1017), [-200, 1200])
    assert.deepEqual(niceRange(25, 15), [14, 26]) // vertauscht
    assert.deepEqual(niceRange(0, 0), [0, 1])
    assert.deepEqual(niceRange(5, 5), [4.9, 5.1]) // konstant: Wert in der Mitte
    assert.deepEqual(niceRange(5.89, 5.89), [5.7, 6])
    assert.deepEqual(niceRange(-12, -12), [-12.1, -11.9])
    assert.deepEqual(niceRange(1013, 1013), [1000, 1030])
    assert.equal(niceRange(null, null), null)
    assert.equal(niceRange(NaN, 1), null)
})

test('niceRange: any range -> contains the values, keeps the sign, uses the height, round limits', () => {
    let seed = 12345
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    for (let k = 0; k < 20000; k++) {
        const e = Math.floor(rnd() * 14) - 6
        const lo = (rnd() * 2 - 0.6) * 10 ** e
        const hi = rnd() < 0.02 ? lo : lo + rnd() * 10 ** (e - Math.floor(rnd() * 4))
        const [a, b] = niceRange(lo, hi)
        const msg = `${lo}..${hi} -> ${a}..${b}`
        assert.ok(a <= lo && b >= hi && a < b, msg)
        assert.ok((a >= 0 || lo < 0) && (b <= 0 || hi > 0), msg) // kreuzt die 0 nicht ohne Grund
        const zero = (lo >= 0 && 3 * lo <= hi) || (hi <= 0 && 3 * hi >= lo)
        if (hi > lo && !zero) assert.ok((hi - lo) / (b - a) > 0.6, msg) // eng: Werte nutzen > 60 % der Hoehe
        if (hi > lo && zero) assert.ok(Math.max(Math.abs(lo), Math.abs(hi)) / (b - a) > 0.75, msg)
        assert.ok(Number(a.toPrecision(10)) === a && Number(b.toPrecision(10)) === b, msg) // keine Rundungsreste (0.30000000000000004)
    }
})

test('series: few values far apart are not joined (fallback: typical row interval)', () => {
    // Kanal 1 nur zweimal, 10 Tage auseinander; Kanal 0 durchgehend alle 10 min
    let edt = '!U 0:m 1:m\n!1700000000 0:1 1:5\n'
    for (let i = 1; i < 50; i++) edt += '!+600 0:1\n'
    edt += `!${1700000000 + 10 * 86400} 0:1 1:6\n`
    const s = buildSeries(parseEdt(edt))
    const c1 = s.channels.find(c => c.ch === 1)
    assert.equal(c1.gaps, 1)
    assert.ok(c1.data.includes(null))
    assert.deepEqual(findGaps([0, 600, 1200], 1.5, 600), [])
    assert.deepEqual(findGaps([0, 600, 1200], 1.5, 0), [])
})


test('sdiGroups: one group per SDI address in channel order, channels without SDI last', () => {
    const base = '@100\n1700\n30\n31\n1000000000\nLTX\n600\n0\n0\n3600\n0\n3600\n3\n31\n6\n1\n0\n-10\n0\n\n0\n'
    const ch = (n, action, unit, xb) => `@${n}\n${action}\n768\n\n0\n${unit}\n9\n0\n0.0\n1.0\n\n\n60\n${xb}\n`
    // 0: Sensor SDI 3 (oC), 1: Cache (%), 2: ohne SDI (V), 3: Sensor SDI 0 (mm), 4: Cache (oC)
    const ip = parseIparam(base + ch(0, 1, 'oC', '3M') + ch(1, 3, '%', '') + ch(2, 1, 'V', '') + ch(3, 1, 'mm', '0M1') + ch(4, 3, 'oC', ''))
    // Kanal 5 hat Daten, fehlt aber im iparam (anderer Parametersatz)
    const edt = parseEdt('!U 0:oC 1:% 2:V 3:mm 4:oC 5:m 90:V\n!1700000000 0:1 1:2 2:3 3:4 4:5 5:6 90:3.6\n!+600 0:1 1:2 2:3 3:4 4:5 5:6\n')
    const g = sdiGroups(buildSeries(edt, ip))
    assert.deepEqual(g.map(x => [x.key, x.sdi, x.channels.map(c => c.ch), x.units]), [
        ['sdi:3', '3', [0, 1], ['oC', '%']],
        ['sdi:0', '0', [3, 4], ['mm', 'oC']],
        ['sdi:-', null, [2, 5], ['V', 'm']],
    ])
    assert.ok(g.every(x => !x.hk))
    assert.deepEqual(sdiGroups(buildSeries(edt, null)), []) // ohne iparam keine SDI-Adressen
})

test('timePresets: at most three periods shorter than the data and long enough for the interval', () => {
    const D = 86400
    assert.deepEqual(timePresets(30 * D - 600, 600), [7 * D, D, 6 * 3600]) // 30 days, 10 min
    assert.deepEqual(timePresets(400 * D, 600), [30 * D, 7 * D, D])
    assert.deepEqual(timePresets(3 * D, 60), [D, 6 * 3600, 3600])
    assert.deepEqual(timePresets(3 * D, 3600), [D]) // 6 h = 6 values: too few
    assert.deepEqual(timePresets(40 * D, D), [30 * D]) // daily values
    assert.deepEqual(timePresets(1800, 10), [])
    assert.deepEqual(timePresets(0), [])
})
