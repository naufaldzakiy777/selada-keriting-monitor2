/**
 * Kontroler UI: navigasi, grafik SVG, kamera, hasil CNN, prediksi LSTM, AI assistant.
 * Semua angka di luar halaman Prediksi berasal dari data real (Firebase + pipeline CV).
 */
(function () {
    'use strict';

    const Sec = window.SecurityUtils;
    const Cfg = window.ConfigStore;
    const FB = window.FirebaseEdgeClient;
    const DS = window.DatasetStore;
    const GS = window.GrowthStore;
    const FC = window.Forecast;
    const AI = window.AIAssistant;
    const CLASSES = GS.CLASSES;

    const $ = (sel, root) => (root || document).querySelector(sel);
    const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
    const esc = Sec.escapeHTML;

    const PAGES = {
        dashboard: { title: 'Dashboard', sub: 'Sensor, pompa, dan lebar daun secara real-time' },
        kamera: { title: 'Kamera & CNN', sub: 'Pantauan kamera, IP portal lokal, dan klasifikasi tahap tumbuh' },
        prediksi: { title: 'Prediksi LSTM', sub: 'Perkiraan lebar daun 4 hari ke depan' },
        history: { title: 'History', sub: 'Riwayat pengamatan telemetri sensor, filter zona, dan ekspor data' },
        ai: { title: 'AI Assistant', sub: 'Tanya jawab agronomi selada keriting' }
    };

    let activePage = 'dashboard';
    const teleWindows = { tanah: 0, suhu: 0, udara: 0 };
    let lastForecast = null;
    let clockTimer = null;

    // Format waktu (WIB)
    const TZ = 'Asia/Jakarta';
    const fmtClock = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: TZ });
    const fmtHM = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });
    const fmtDay = t => new Date(t).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', timeZone: TZ });
    const fmtFullDate = t => new Date(t).toLocaleDateString('id-ID', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: TZ });
    const fmtDayTime = t => fmtDay(t) + ' ' + fmtHM(t);

    function updateClock() {
        const now = new Date();
        const clockEl = $('#wibClock');
        const dateEl = $('#wibDate');
        if (clockEl) {
            clockEl.textContent = fmtClock(now) + ' WIB';
            if (typeof clockEl.setAttribute === 'function') {
                clockEl.setAttribute('datetime', now.toISOString());
            }
        }
        if (dateEl) {
            dateEl.textContent = fmtFullDate(now);
        }
    }

    async function copyTextSafe(text) {
        if (!text) return false;
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (_) {}
        }
        if (typeof document !== 'undefined' && document.body && typeof document.execCommand === 'function') {
            const prev = document.activeElement;
            const field = document.createElement('textarea');
            field.value = text;
            field.setAttribute('readonly', '');
            field.style.position = 'fixed';
            field.style.top = '0';
            field.style.opacity = '0';
            document.body.appendChild(field);
            field.select();
            try {
                return Boolean(document.execCommand('copy'));
            } catch (_) {
                return false;
            } finally {
                field.remove();
                if (prev && typeof prev.focus === 'function') prev.focus();
            }
        }
        return false;
    }

    // Utilitas UI
    function setBadge(el, text, tone) {
        if (!el) return;
        el.textContent = text;
        el.className = 'badge ' + (tone || 'muted');
    }

    let toastTimer = null;
    function toast(msg) {
        const el = $('#toast');
        el.textContent = msg;
        el.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
    }

    function setSeg(seg, value) {
        $$('button', seg).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === String(value))));
    }

    function renderStatBar(el, items) {
        if (!el) return;
        el.textContent = '';
        items.forEach(it => {
            const box = document.createElement('div');
            box.className = 'stat-item';
            const sm = document.createElement('small');
            sm.textContent = it[0];
            const b = document.createElement('b');
            b.textContent = it[1];
            box.appendChild(sm);
            box.appendChild(b);
            el.appendChild(box);
        });
    }

    function downsample(pts, max) {
        if (pts.length <= max) return pts;
        const step = pts.length / max;
        const out = [];
        for (let i = 0; i < max; i++) out.push(pts[Math.floor(i * step)]);
        out.push(pts[pts.length - 1]);
        return out;
    }

    // Grafik SVG: { series:[{label,color,pts:[[x,y]],dash,step}], yMin,yMax,yTicks,xFmt,yFmt,empty,readout,defaultReadout }
    function drawChart(host, cfg) {
        host.textContent = '';
        const all = [];
        cfg.series.forEach(s => s.pts.forEach(p => all.push(p)));
        if (!all.length) {
            const e = document.createElement('div');
            e.className = 'empty';
            e.textContent = cfg.empty || 'NO DATA';
            host.appendChild(e);
            if (cfg.readout) cfg.readout.textContent = '';
            return;
        }

        const W = Math.max(260, host.clientWidth || 320);
        const H = 220;
        const pad = { t: 12, r: 14, b: 26, l: 44 };
        const iw = W - pad.l - pad.r;
        const ih = H - pad.t - pad.b;

        let x0 = Infinity, x1 = -Infinity, ymin = Infinity, ymax = -Infinity;
        all.forEach(p => {
            if (p[0] < x0) x0 = p[0];
            if (p[0] > x1) x1 = p[0];
            if (p[1] < ymin) ymin = p[1];
            if (p[1] > ymax) ymax = p[1];
        });
        if (x1 === x0) { x0 -= 1; x1 += 1; }
        let y0 = cfg.yMin !== undefined ? cfg.yMin : ymin;
        let y1 = cfg.yMax !== undefined ? cfg.yMax : ymax;
        if (cfg.yMin === undefined || cfg.yMax === undefined) {
            const span = (y1 - y0) || Math.max(1, Math.abs(y1) * 0.1);
            if (cfg.yMin === undefined) y0 -= span * 0.12;
            if (cfg.yMax === undefined) y1 += span * 0.12;
            if (cfg.floor0 && y0 < 0) y0 = 0;
        }
        const yr = (y1 - y0) || 1;
        const X = v => pad.l + ((v - x0) / (x1 - x0)) * iw;
        const Y = v => pad.t + (1 - (v - y0) / yr) * ih;
        const yFmt = cfg.yFmt || (v => String(Math.round(v * 10) / 10));
        const xFmt = cfg.xFmt || String;

        let svg = '';
        const ticks = cfg.yTicks || [0, 1, 2, 3].map(i => y0 + (yr * i) / 3);
        ticks.forEach(v => {
            const y = Y(v).toFixed(1);
            svg += `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}"/>` +
                `<text class="axis" x="${pad.l - 6}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end">${esc(yFmt(v))}</text>`;
        });
        [0, 1, 2, 3].forEach(i => {
            const v = x0 + ((x1 - x0) * i) / 3;
            const anchor = i === 0 ? 'start' : (i === 3 ? 'end' : 'middle');
            svg += `<text class="axis" x="${X(v).toFixed(1)}" y="${H - 7}" text-anchor="${anchor}">${esc(xFmt(v))}</text>`;
        });

        cfg.series.forEach(s => {
            if (!s.pts.length) return;
            const pts = s.pts;
            let d = '';
            pts.forEach((p, i) => {
                const px = X(p[0]).toFixed(1);
                const py = Y(p[1]).toFixed(1);
                if (i === 0) d += `M${px},${py}`;
                else if (s.step) d += `H${px}V${py}`;
                else d += `L${px},${py}`;
            });
            svg += `<path d="${d}" fill="none" style="stroke:${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${s.dash ? ' stroke-dasharray="6 5"' : ''}/>`;
            if (pts.length <= 40) {
                pts.forEach(p => { svg += `<circle cx="${X(p[0]).toFixed(1)}" cy="${Y(p[1]).toFixed(1)}" r="3" style="fill:${s.color}"/>`; });
            }
        });
        svg += `<line class="cross" x1="0" x2="0" y1="${pad.t}" y2="${H - pad.b}" visibility="hidden"/>`;
        svg += `<rect class="hit" x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}" fill="transparent"/>`;
        host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(cfg.label || 'Grafik')}">${svg}</svg>`;

        const ro = cfg.readout;
        const defaultText = cfg.defaultReadout || '';
        if (ro) ro.textContent = defaultText;

        const hit = $('.hit', host);
        const cross = $('.cross', host);
        const svgEl = $('svg', host);
        const nearest = (s, xv) => {
            let best = s.pts[0];
            let bd = Math.abs(best[0] - xv);
            for (let i = 1; i < s.pts.length; i++) {
                const dd = Math.abs(s.pts[i][0] - xv);
                if (dd < bd) { bd = dd; best = s.pts[i]; }
            }
            return best;
        };
        const onMove = ev => {
            const r = svgEl.getBoundingClientRect();
            if (!r || !r.width) return;
            const px = ((ev.clientX - r.left) / r.width) * W;
            const xv = x0 + ((px - pad.l) / iw) * (x1 - x0);
            const parts = [];
            let cx = null;
            cfg.series.forEach(s => {
                if (!s.pts.length) return;
                const p = nearest(s, xv);
                if (cx === null) cx = X(p[0]);
                parts.push(`${s.label}: ${yFmt(p[1])}${cfg.unit || ''} (${xFmt(p[0])})`);
            });
            if (cx === null || !Number.isFinite(cx)) return;
            cross.setAttribute('x1', cx);
            cross.setAttribute('x2', cx);
            cross.setAttribute('visibility', 'visible');
            if (ro) ro.textContent = parts.join('  ·  ');
        };
        const onLeave = () => {
            cross.setAttribute('visibility', 'hidden');
            if (ro) ro.textContent = defaultText;
        };
        hit.addEventListener('pointermove', onMove);
        hit.addEventListener('pointerdown', onMove);
        hit.addEventListener('pointerleave', onLeave);
    }

    // Status koneksi
    const CONN = {
        connecting: ['Menghubungkan…', 'muted'],
        connected: ['Live', 'ok'],
        stale: ['ESP32 offline', 'warn'],
        empty: ['Belum ada data', 'warn'],
        offline: ['Cache offline', 'warn'],
        disconnected: ['Terputus', 'err']
    };

    function onConnStatus(state, msg) {
        if (state === 'disconnected' && !FB.isPolling) return;
        const m = CONN[state] || CONN.connecting;
        const el = $('#connBadge');
        setBadge(el, m[0], m[1]);
        el.title = msg || '';
    }

    // Dashboard
    function renderKPIs() {
        const r = DS.getLatest();
        const has = !!r;
        $('#vSoil').textContent = has ? r.tanah : '--';
        $('#vTemp').textContent = has ? r.suhu.toFixed(1) : '--';
        $('#vAir').textContent = has ? r.udara : '--';

        if (has) {
            const z = DS.zoneOf(r.tanah);
            setBadge($('#bSoil'), DS.zoneLabel(z), z === 'ok' ? 'ok' : 'warn');
            const S = Cfg.get();
            $('#sSoil').textContent = `Target ${S.dry}–${S.wet}%`;
            setBadge($('#bTemp'), r.suhu < 15 ? 'Dingin' : (r.suhu > 24 ? (r.suhu > 28 ? 'Panas' : 'Hangat') : 'Optimal'),
                r.suhu >= 15 && r.suhu <= 24 ? 'ok' : 'warn');
            setBadge($('#bAir'), r.udara < 60 ? 'Kering' : (r.udara > 80 ? 'Lembap' : 'Optimal'),
                r.udara >= 60 && r.udara <= 80 ? 'ok' : 'warn');

            const pump = $('#vPump');
            if (typeof r.relayActual === 'boolean') {
                pump.textContent = r.relayActual ? 'ON' : 'OFF';
                setBadge($('#bPump'), r.relayActual ? 'Irigasi aktif' : 'Siaga', r.relayActual ? 'info' : 'ok');
            } else {
                pump.textContent = '--';
                setBadge($('#bPump'), 'Tanpa feedback', 'muted');
            }
        } else {
            setBadge($('#bSoil'), 'NO DATA', 'muted');
            setBadge($('#bTemp'), 'NO DATA', 'muted');
            setBadge($('#bAir'), 'NO DATA', 'muted');
            setBadge($('#bPump'), 'NO DATA', 'muted');
            $('#vPump').textContent = '--';
        }

        const leaf = GS.latest();
        const modelSt = GS.getModelStatus();
        if (leaf && leaf.cls !== 'bukan_selada' && leaf.width !== null) {
            $('#vLeaf').textContent = leaf.width.toFixed(1);
            const c = leaf.cls ? CLASSES[leaf.cls] : null;
            const confTxt = leaf.conf !== null && Number.isFinite(leaf.conf) ? ` (${Math.round(leaf.conf * 100)}%)` : '';
            setBadge($('#bLeaf'), c ? `${c.label}${confTxt}` : 'CNN: ' + modelSt.status, c ? c.tone : 'muted');
            const verTxt = leaf.modelVersion ? ` · ${leaf.modelVersion}` : '';
            $('#sLeaf').textContent = (leaf.hst ? `HST ke-${leaf.hst} · ` : '') + fmtDayTime(leaf.t) + verTxt;
        } else if (leaf && leaf.cls === 'bukan_selada') {
            $('#vLeaf').textContent = '--';
            setBadge($('#bLeaf'), 'Bukan Selada · BELUM TERSEDIA', 'muted');
            $('#sLeaf').textContent = fmtDayTime(leaf.t);
        } else {
            $('#vLeaf').textContent = '--';
            setBadge($('#bLeaf'), 'NO DATA', 'muted');
            $('#sLeaf').textContent = 'Belum ada citra valid';
        }
    }

    const WIN_LABELS = {
        0: 'Semua waktu',
        60: '1 menit terakhir',
        300: '5 menit terakhir',
        900: '15 menit terakhir',
        3600: '1 jam terakhir'
    };

    const TELE_CARDS = {
        tanah: {
            label: 'Kelembapan Tanah',
            unit: '%',
            color: 'var(--accent)',
            get: r => r.tanah,
            fmtVal: v => Math.round(v) + '%',
            yMin: 0,
            yMax: 100,
            valSel: '#vChartSoil',
            badgeSel: '#bChartSoil',
            winSel: '#winSoil',
            rangeSel: '#rangeSoil',
            statSel: '#statSoil',
            chartSel: '#chSoil',
            roSel: '#roSoil',
            statusOf: v => {
                const z = DS.zoneOf(v);
                return [DS.zoneLabel(z), z === 'ok' ? 'ok' : 'warn'];
            }
        },
        suhu: {
            label: 'Suhu Udara',
            unit: '°C',
            color: 'var(--amber)',
            get: r => r.suhu,
            fmtVal: v => v.toFixed(1) + '°C',
            valSel: '#vChartTemp',
            badgeSel: '#bChartTemp',
            winSel: '#winTemp',
            rangeSel: '#rangeTemp',
            statSel: '#statTemp',
            chartSel: '#chTemp',
            roSel: '#roTemp',
            statusOf: v => [
                v < 15 ? 'Dingin' : (v > 24 ? (v > 28 ? 'Panas' : 'Hangat') : 'Optimal'),
                v >= 15 && v <= 24 ? 'ok' : (v > 28 ? 'err' : 'warn')
            ]
        },
        udara: {
            label: 'Kelembapan Udara',
            unit: '%',
            color: 'var(--blue)',
            get: r => r.udara,
            fmtVal: v => Math.round(v) + '%',
            yMin: 0,
            yMax: 100,
            valSel: '#vChartAir',
            badgeSel: '#bChartAir',
            winSel: '#winAir',
            rangeSel: '#rangeAir',
            statSel: '#statAir',
            chartSel: '#chAir',
            roSel: '#roAir',
            statusOf: v => [
                v < 60 ? 'Kering' : (v > 80 ? 'Lembap' : 'Optimal'),
                v >= 60 && v <= 80 ? 'ok' : 'warn'
            ]
        }
    };

    function renderSingleTeleChart(key) {
        const m = TELE_CARDS[key];
        if (!m) return;
        const winSec = teleWindows[key] || 0;
        const winLabel = WIN_LABELS[winSec] || 'Semua waktu';
        const latest = DS.getLatest();
        const latestVal = latest ? m.get(latest) : null;

        if (key === 'tanah' && $('#subChartSoil')) {
            const S = Cfg.get();
            $('#subChartSoil').textContent = `Target histeresis ${S.dry}–${S.wet}%`;
        }

        const valEl = $(m.valSel);
        const badgeEl = $(m.badgeSel);
        if (latestVal !== null && Number.isFinite(latestVal)) {
            if (valEl) valEl.textContent = m.fmtVal(latestVal);
            const [stText, stTone] = m.statusOf(latestVal);
            setBadge(badgeEl, stText, stTone);
        } else {
            if (valEl) valEl.textContent = '--';
            setBadge(badgeEl, 'NO DATA', 'muted');
        }

        const rows = DS.getWindow(winSec);
        const rawPts = rows.map(r => [r.t, m.get(r)]).filter(p => p[1] !== null && Number.isFinite(p[1]));
        let min = Infinity, max = -Infinity, sum = 0;
        rawPts.forEach(p => {
            if (p[1] < min) min = p[1];
            if (p[1] > max) max = p[1];
            sum += p[1];
        });
        const avg = rawPts.length ? (sum / rawPts.length) : null;
        const fmtNum = v => (Math.round(v * 10) / 10) + m.unit;
        renderStatBar($(m.statSel), [
            ['Sampel', String(rawPts.length)],
            ['Minimum', rawPts.length ? fmtNum(min) : '--'],
            ['Rata-rata', avg !== null ? fmtNum(avg) : '--'],
            ['Maksimum', rawPts.length ? fmtNum(max) : '--']
        ]);

        const rangeEl = $(m.rangeSel);
        if (rangeEl) {
            if (rawPts.length >= 2) {
                rangeEl.textContent = `Rentang waktu: ${winLabel} · ${fmtHM(rawPts[0][0])}–${fmtHM(rawPts[rawPts.length - 1][0])} WIB`;
            } else if (rawPts.length === 1) {
                rangeEl.textContent = `Rentang waktu: ${winLabel} · ${fmtClock(rawPts[0][0])} WIB`;
            } else {
                rangeEl.textContent = `Rentang waktu: ${winLabel} · menunggu data`;
            }
        }

        const pts = downsample(rawPts, 500);
        const last = pts.length ? pts[pts.length - 1] : null;
        const host = $(m.chartSel);
        if (!host) return;
        drawChart(host, {
            label: 'Grafik ' + m.label,
            series: [{ label: m.label, color: m.color, pts: pts }],
            yMin: m.yMin,
            yMax: m.yMax,
            unit: m.unit,
            xFmt: fmtHM,
            empty: 'NO DATA · menunggu telemetri sensor',
            readout: $(m.roSel),
            defaultReadout: last ? `Terakhir: ${last[1]}${m.unit} · ${fmtClock(last[0])} WIB` : ''
        });
    }

    function renderTeleCharts() {
        renderSingleTeleChart('tanah');
        renderSingleTeleChart('suhu');
        renderSingleTeleChart('udara');
    }

    function renderLeafChart() {
        const st = GS.widthStats();
        renderStatBar($('#leafStatBar'), [
            ['Citra Valid', String(st.count)],
            ['Rata-rata', st.avg !== null ? st.avg.toFixed(1) + ' px' : '--'],
            ['Minimum', st.min !== null ? st.min.toFixed(1) + ' px' : '--'],
            ['Maksimum', st.max !== null ? st.max.toFixed(1) + ' px' : '--']
        ]);
        const pts = downsample(GS.lettuceRecords().map(r => [r.t, r.width]), 500);
        const last = pts.length ? pts[pts.length - 1] : null;
        drawChart($('#chLeaf'), {
            label: 'Grafik lebar daun',
            series: [{ label: 'Lebar daun', color: 'var(--accent)', pts: pts }],
            floor0: true,
            unit: ' px',
            xFmt: fmtDay,
            empty: 'NO DATA · belum ada citra valid dengan lebar daun',
            readout: $('#roLeaf'),
            defaultReadout: last ? `Terakhir: ${last[1].toFixed(1)} px · ${fmtDayTime(last[0])}` : ''
        });
    }

    function renderLog() {
        const body = $('#logBody');
        if (!body) return;
        body.textContent = '';
        const q = DS.queryHistory({
            search: $('#logSearch') ? $('#logSearch').value : '',
            status: $('#logZone') ? $('#logZone').value : 'all',
            range: $('#logRange') ? Number($('#logRange').value) : 0,
            agg: $('#logAgg') ? $('#logAgg').value === '1' : false,
            per: 10
        });
        const allRows = DS.getAll();
        const zoneShare = DS.calculateZoneShare(q.allFiltered);
        const srcLabel = allRows.length
            ? (DS.source === 'live' ? 'Live RTDB' : 'Cache Offline')
            : 'Belum ada';
        renderStatBar($('#histStatBar'), [
            ['Total Rekaman', String(allRows.length)],
            ['Hasil Filter', String(q.total)],
            ['Zona Optimal', q.allFiltered.length ? zoneShare.ok + '%' : '--'],
            ['Sumber Data', srcLabel]
        ]);

        const pageInfo = $('#logPageInfo');
        if (pageInfo) pageInfo.textContent = `Halaman ${q.page} dari ${q.totalPages} (${q.total} baris)`;
        if ($('#logPrev')) $('#logPrev').disabled = q.page <= 1;
        if ($('#logNext')) $('#logNext').disabled = q.page >= q.totalPages;

        if (!q.rows.length) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 6;
            td.className = 'empty-row';
            td.textContent = allRows.length ? 'Tidak ada rekaman yang cocok dengan filter.' : 'Belum ada telemetri.';
            tr.appendChild(td);
            body.appendChild(tr);
            return;
        }
        q.rows.forEach(r => {
            const tr = document.createElement('tr');
            const relay = typeof r.relayActual === 'boolean' ? (r.relayActual ? 'ON' : 'OFF') : '--';
            const timeLbl = r.samples ? `${fmtDayTime(r.t)} (${r.samples}x)` : `${fmtDay(r.t)} ${fmtClock(r.t)}`;
            [timeLbl, r.tanah + '%', r.udara + '%', r.suhu.toFixed(1) + '°C', DS.zoneLabel(DS.zoneOf(r.tanah)), relay].forEach((v, idx) => {
                const td = document.createElement('td');
                if (idx === 4) td.className = 'cell-text';
                td.textContent = v;
                tr.appendChild(td);
            });
            body.appendChild(tr);
        });
    }

    function renderHistory() {
        renderLog();
    }

    function syncConfigForm() {
        const S = Cfg.get();
        if ($('#cfgFirebase')) $('#cfgFirebase').value = S.firebase || '';
        if ($('#cfgPoll')) $('#cfgPoll').value = S.poll || 2000;
        if ($('#cfgOffline')) $('#cfgOffline').value = S.offlineSec || 15;
        if ($('#cfgDry')) $('#cfgDry').value = S.dry || 65;
        if ($('#cfgWet')) $('#cfgWet').value = S.wet || 78;
    }

    function renderDashboard() {
        updateClock();
        renderKPIs();
        renderTeleCharts();
        renderLeafChart();
        syncConfigForm();
    }

    function bindHistory() {
        const resetLogPageAndRender = () => {
            DS.H.page = 1;
            renderLog();
        };
        if ($('#logSearch')) $('#logSearch').addEventListener('input', resetLogPageAndRender);
        if ($('#logZone')) $('#logZone').addEventListener('change', resetLogPageAndRender);
        if ($('#logRange')) $('#logRange').addEventListener('change', resetLogPageAndRender);
        if ($('#logAgg')) $('#logAgg').addEventListener('change', resetLogPageAndRender);
        if ($('#logPrev')) $('#logPrev').addEventListener('click', () => { DS.H.page = Math.max(1, DS.H.page - 1); renderLog(); });
        if ($('#logNext')) $('#logNext').addEventListener('click', () => { DS.H.page += 1; renderLog(); });

        if ($('#btnCsv')) {
            $('#btnCsv').addEventListener('click', () => {
                const q = DS.queryHistory();
                if (!q.allFiltered.length) { toast('Belum ada data untuk diunduh'); return; }
                const blob = new Blob([DS.toCSV(q.allFiltered)], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'telemetri_kelompok5.csv';
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            });
        }
        if ($('#btnCopy')) {
            $('#btnCopy').addEventListener('click', async () => {
                const q = DS.queryHistory();
                const rows = q.allFiltered.slice(0, 100);
                if (!rows.length) { toast('Belum ada data untuk disalin'); return; }
                const ok = await copyTextSafe(JSON.stringify(rows, null, 2));
                toast(ok ? 'JSON disalin' : 'Browser menolak akses clipboard');
            });
        }
    }

    function bindDashboard() {
        Object.keys(TELE_CARDS).forEach(key => {
            const sel = $(TELE_CARDS[key].winSel);
            if (!sel) return;
            sel.value = String(teleWindows[key]);
            sel.addEventListener('change', () => {
                teleWindows[key] = Number(sel.value) || 0;
                renderSingleTeleChart(key);
            });
        });

        // Pengelolaan Konfigurasi Sistem & Koneksi Firebase RTDB (Non-Destruktif)
        const cfgFieldIds = ['#cfgFirebase', '#cfgPoll', '#cfgOffline', '#cfgDry', '#cfgWet'];
        const setFieldInvalid = (el, invalid) => {
            if (!el) return;
            el.classList.toggle('is-invalid', Boolean(invalid));
            if (invalid) {
                el.setAttribute('aria-invalid', 'true');
                el.setAttribute('aria-describedby', 'cfgStatus');
            } else {
                el.removeAttribute('aria-invalid');
                el.removeAttribute('aria-describedby');
            }
        };
        const clearCfgInvalid = () => cfgFieldIds.forEach(sel => setFieldInvalid($(sel), false));
        cfgFieldIds.forEach(sel => {
            const el = $(sel);
            if (el) el.addEventListener('input', () => setFieldInvalid(el, false));
        });

        syncConfigForm();
        if ($('#btnCfgSave')) {
            $('#btnCfgSave').addEventListener('click', () => {
                clearCfgInvalid();
                const rawUrl = ($('#cfgFirebase').value || '').trim();
                if (!Sec.isValidFirebaseUrl(rawUrl)) {
                    setFieldInvalid($('#cfgFirebase'), true);
                    $('#cfgStatus').textContent = 'URL Firebase tidak valid. Harus memakai https:// dan domain .firebaseio.com atau .firebasedatabase.app.';
                    return;
                }
                const poll = Sec.validateNumber($('#cfgPoll').value, 1000, 60000, null);
                if (poll === null) {
                    setFieldInvalid($('#cfgPoll'), true);
                    $('#cfgStatus').textContent = 'Interval polling harus berada di antara 1000 hingga 60000 ms.';
                    return;
                }
                const off = Sec.validateNumber($('#cfgOffline').value, 5, 300, null);
                if (off === null) {
                    setFieldInvalid($('#cfgOffline'), true);
                    $('#cfgStatus').textContent = 'Batas offline ESP32 harus berada di antara 5 hingga 300 detik.';
                    return;
                }
                const dry = Sec.validateNumber($('#cfgDry').value, 10, 90, null);
                if (dry === null) {
                    setFieldInvalid($('#cfgDry'), true);
                    $('#cfgStatus').textContent = 'Batas kering pompa ON harus berada di antara 10% hingga 90%.';
                    return;
                }
                const wet = Sec.validateNumber($('#cfgWet').value, 15, 98, null);
                if (wet === null) {
                    setFieldInvalid($('#cfgWet'), true);
                    $('#cfgStatus').textContent = 'Batas basah pompa OFF harus berada di antara 15% hingga 98%.';
                    return;
                }
                if (dry >= wet) {
                    setFieldInvalid($('#cfgDry'), true);
                    setFieldInvalid($('#cfgWet'), true);
                    $('#cfgStatus').textContent = 'Batas Kering (%) harus lebih kecil daripada Batas Basah (%).';
                    return;
                }
                const S = Cfg.get();
                S.firebase = rawUrl;
                S.poll = poll;
                S.offlineSec = off;
                S.dry = dry;
                S.wet = wet;
                Cfg.save();
                FB.restart();
                GS.load();
                renderDashboard();
                $('#cfgStatus').textContent = 'Konfigurasi disimpan dan koneksi Firebase RTDB diperbarui tanpa mengubah data lama.';
                toast('Konfigurasi disimpan');
            });
        }
        if ($('#btnCfgTest')) {
            $('#btnCfgTest').addEventListener('click', async () => {
                const rawUrl = ($('#cfgFirebase').value || '').trim();
                $('#cfgStatus').textContent = 'Menguji koneksi ke Firebase RTDB…';
                const res = await FB.testConnection(rawUrl);
                if (res.ok) {
                    const lastInfo = res.latest ? ` · data terakhir ${fmtDayTime(res.latest.t)}` : '';
                    $('#cfgStatus').textContent = `Koneksi Firebase RTDB berhasil (${res.count} sampel terbaca${lastInfo}).`;
                    toast('Koneksi RTDB berhasil');
                } else {
                    $('#cfgStatus').textContent = `Gagal terhubung ke Firebase RTDB: ${res.error}`;
                    toast('Uji koneksi gagal');
                }
            });
        }
        if ($('#btnCfgSync')) {
            $('#btnCfgSync').addEventListener('click', async () => {
                $('#cfgStatus').textContent = 'Menyinkronkan data sensor, metadata pertumbuhan, dan dataset CNN…';
                FB.restart();
                await GS.load();
                renderDashboard();
                $('#cfgStatus').textContent = 'Sinkronisasi selesai.';
                toast('Data disinkronkan');
            });
        }
        if ($('#btnCfgReset')) {
            $('#btnCfgReset').addEventListener('click', () => {
                clearCfgInvalid();
                Cfg.reset();
                syncConfigForm();
                FB.restart();
                GS.load();
                renderDashboard();
                $('#cfgStatus').textContent = 'Pengaturan tampilan lokal dikembalikan ke default Kelompok 5 (data database tetap utuh).';
                toast('Pengaturan default diterapkan');
            });
        }
    }

    // Kamera ESP32-CAM & Deteksi Kematangan Selada (ExG + MobileNetV2 TF.js)
    const cam = { running: false, mode: 'stream', timer: null, statusTimer: null, connectTimer: null, reqToken: 0, node: null };

    const DET_TF_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
    const DET_MODEL_URL = 'models/tfjs/model.json';
    const DET_CLASSES_URL = 'models/class_names.json';
    const DET_DEFAULT_CLASSES = ['siap_panen', 'mendekati_panen', 'masa_pertumbuhan'];
    const DET_MIN_GREEN_PCT = 2.5;
    const DET_MIN_AREA_PX = 150;
    const DET_MIN_WIDTH_PX = 12;
    const DET_MIN_LUM = 20;

    const det = {
        tfPromise: null,
        modelPromise: null,
        model: null,
        backend: '',
        classNames: DET_DEFAULT_CLASSES.slice(),
        reqToken: 0,
        objectUrl: '',
        lastSource: null,
        lastSeg: null,
        lastProbs: null,
        lastSourceName: '',
        lastFileSizeTxt: ''
    };

    function buildSafePortalUrl(raw) {
        const host = Sec.isValidCameraHost(raw);
        if (!host) return null;
        try {
            const parsed = new URL('http://' + host);
            if (parsed.protocol !== 'http:') return null;
            return { host: host, url: 'http://' + host };
        } catch (_) {
            return null;
        }
    }

    function updateCamPortalInfo(rawVal) {
        const raw = rawVal !== undefined ? String(rawVal) : ($('#camIp') ? $('#camIp').value : (Cfg.get().camIp || ''));
        const trimmed = raw.trim();
        const safe = buildSafePortalUrl(trimmed);
        const ipEl = $('#camActiveIp');
        const urlEl = $('#camPortalUrl');
        const linkEl = $('#camPortalLink');
        const copyBtn = $('#camPortalCopy');
        const lanEl = $('#camLanInfo');

        if (lanEl) {
            if (location.protocol === 'https:') {
                lanEl.textContent = 'Akses HTTPS aktif: buka portal HTTP kamera di tab baru pada jaringan Wi-Fi lokal yang sama.';
            } else {
                const hostLbl = location.host ? ` (${location.host})` : '';
                lanEl.textContent = `Akses HTTP LAN lokal aktif${hostLbl}: stream dan portal kamera dapat diakses langsung.`;
            }
        }

        if (safe) {
            if (ipEl) ipEl.textContent = safe.host;
            if (urlEl) urlEl.textContent = safe.url;
            if (linkEl) {
                linkEl.setAttribute('href', safe.url);
                linkEl.setAttribute('target', '_blank');
                linkEl.setAttribute('rel', 'noopener noreferrer');
                linkEl.hidden = false;
            }
            if (copyBtn) copyBtn.disabled = false;
        } else {
            if (ipEl) ipEl.textContent = trimmed ? 'Format ditolak' : 'Belum diatur';
            if (urlEl) urlEl.textContent = trimmed ? 'Alamat tidak lolos validasi host' : 'Masukkan IP kamera valid (mis. 192.168.1.50)';
            if (linkEl) {
                linkEl.removeAttribute('href');
                linkEl.hidden = true;
            }
            if (copyBtn) copyBtn.disabled = true;
        }
        return safe;
    }

    function renderCamNodeMeta() {
        const n = cam.node;
        renderStatBar($('#camNodeMeta'), [
            ['Status Node', n ? (n.reachable ? 'ONLINE' : 'OFFLINE') : 'Belum terhubung'],
            ['Sinyal Wi-Fi', n && n.rssi !== null ? n.rssi + ' dBm' : '--'],
            ['Slot Terakhir', n && n.lastSlot ? n.lastSlot : '--'],
            ['Foto Terunggah', n && n.uploaded !== null ? String(n.uploaded) : '--']
        ]);
    }

    async function pollCamNodeStatus(host) {
        if (!host || location.protocol === 'https:' || !cam.running) return;
        try {
            const ctrl = new AbortController();
            const tid = setTimeout(() => ctrl.abort(), 3500);
            const resp = await fetch(`http://${host}/status?t=${Date.now()}`, { signal: ctrl.signal });
            clearTimeout(tid);
            if (!cam.running) return;
            if (resp && resp.ok) {
                const d = await resp.json();
                if (!cam.running) return;
                cam.node = {
                    reachable: true,
                    rssi: Number.isFinite(Number(d.rssi)) ? Number(d.rssi) : null,
                    lastSlot: d.last_slot ? String(d.last_slot) : '',
                    uploaded: Number.isFinite(Number(d.uploaded)) ? Number(d.uploaded) : null
                };
            } else {
                cam.node = { reachable: false, rssi: null, lastSlot: '', uploaded: null };
            }
        } catch {
            if (!cam.running) return;
            cam.node = { reachable: false, rssi: null, lastSlot: '', uploaded: null };
        }
        renderCamNodeMeta();
    }

    function camShow(msg) {
        $('#camMsg').textContent = msg;
        $('#camMsg').hidden = false;
        $('#camImg').hidden = true;
    }

    function setCamError(msg) {
        const errEl = $('#camError');
        const ipEl = $('#camIp');
        if (errEl) {
            errEl.textContent = msg || '';
            errEl.hidden = !msg;
        }
        if (ipEl) {
            ipEl.classList.toggle('is-invalid', Boolean(msg));
            if (msg) {
                ipEl.setAttribute('aria-invalid', 'true');
                ipEl.setAttribute('aria-describedby', 'camError');
            } else {
                ipEl.removeAttribute('aria-invalid');
                ipEl.removeAttribute('aria-describedby');
            }
        }
    }

    function camStop(msg) {
        cam.running = false;
        cam.reqToken++;
        clearTimeout(cam.timer);
        cam.timer = null;
        clearTimeout(cam.connectTimer);
        cam.connectTimer = null;
        clearInterval(cam.statusTimer);
        cam.statusTimer = null;
        cam.node = null;
        const img = $('#camImg');
        img.onload = null;
        img.onerror = null;
        img.removeAttribute('src');
        $('#camOff').hidden = true;
        $('#camGo').hidden = false;
        if ($('#detFromCam')) $('#detFromCam').disabled = true;
        setBadge($('#camBadge'), 'Terputus', 'muted');
        camShow(msg || 'Masukkan IP kamera untuk memulai.');
        renderCamNodeMeta();
    }

    function camStart() {
        const raw = $('#camIp').value;
        const host = Sec.isValidCameraHost(raw);
        if (!host) {
            setBadge($('#camBadge'), 'IP tidak valid', 'err');
            setCamError('Format IP/host tidak valid. Gunakan contoh: 192.168.1.50 atau esp32cam.local');
            camShow('Alamat IP/host kamera tidak valid.');
            return;
        }
        setCamError('');
        const name = host.split(':')[0];
        const streamHost = host.includes(':') ? host : name + ':81';
        Cfg.get().camIp = host;
        Cfg.save();
        updateCamPortalInfo(host);

        camStop();
        const reqToken = ++cam.reqToken;
        cam.running = true;
        $('#camOff').hidden = false;
        $('#camGo').hidden = true;
        setBadge($('#camBadge'), 'Menghubungkan…', 'warn');
        camShow('Menghubungkan ke kamera…');
        pollCamNodeStatus(host);
        cam.statusTimer = setInterval(() => pollCamNodeStatus(host), 15000);

        const img = $('#camImg');
        const fail = () => {
            if (!cam.running || reqToken !== cam.reqToken) return;
            cam.running = false;
            clearTimeout(cam.timer);
            cam.timer = null;
            clearTimeout(cam.connectTimer);
            cam.connectTimer = null;
            // Stop the 15s node-status poll as well; otherwise it keeps running
            // forever across page switches because #camOff is now hidden.
            clearInterval(cam.statusTimer);
            cam.statusTimer = null;
            cam.node = null;
            img.onload = null;
            img.onerror = null;
            img.removeAttribute('src');
            $('#camOff').hidden = true;
            $('#camGo').hidden = false;
            if ($('#detFromCam')) $('#detFromCam').disabled = true;
            setBadge($('#camBadge'), 'Gagal', 'err');
            const httpsNote = location.protocol === 'https:'
                ? ' Halaman HTTPS memblokir kamera HTTP lokal; buka lewat HTTP LAN.'
                : ' Pastikan ESP32-CAM menyala dan satu jaringan Wi-Fi.';
            camShow('Kamera tidak merespons.' + httpsNote);
            renderCamNodeMeta();
        };
        const live = () => {
            if (!cam.running || reqToken !== cam.reqToken) return;
            clearTimeout(cam.connectTimer);
            cam.connectTimer = null;
            setBadge($('#camBadge'), 'Live', 'ok');
            $('#camMsg').hidden = true;
            img.hidden = false;
            if ($('#detFromCam')) $('#detFromCam').disabled = false;
        };

        if (cam.mode === 'stream') {
            cam.connectTimer = setTimeout(fail, 10000);
            img.onload = live;
            img.onerror = fail;
            img.src = `http://${streamHost}/stream?t=${Date.now()}`;
        } else {
            const tick = () => {
                if (!cam.running || reqToken !== cam.reqToken) return;
                clearTimeout(cam.connectTimer);
                cam.connectTimer = setTimeout(fail, 10000);
                img.onload = () => {
                    if (!cam.running || reqToken !== cam.reqToken) return;
                    live();
                    cam.timer = setTimeout(tick, 3000);
                };
                img.onerror = fail;
                img.src = `http://${host}/capture?t=${Date.now()}`;
            };
            tick();
        }
    }

    function fmtBytes(bytes) {
        const n = Number(bytes) || 0;
        if (n < 1024) return `${n} B`;
        if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
        return `${(n / 1048576).toFixed(2)} MB`;
    }

    function getDetPxPerCm() {
        const el = $('#detPxPerCm');
        const v = el ? Sec.validateNumber(el.value, 1, 200, 40) : 40;
        return v !== null ? v : 40;
    }

    function morphPass(mask, w, h, erode) {
        const out = new Uint8Array(w * h);
        for (let y = 1; y < h - 1; y++) {
            const row = y * w;
            for (let x = 1; x < w - 1; x++) {
                let hit = erode ? 1 : 0;
                for (let dy = -1; dy <= 1; dy++) {
                    const nRow = (y + dy) * w;
                    for (let dx = -1; dx <= 1; dx++) {
                        const v = mask[nRow + x + dx];
                        if (erode && !v) { hit = 0; break; }
                        if (!erode && v) { hit = 1; break; }
                    }
                    if ((erode && !hit) || (!erode && hit)) break;
                }
                out[row + x] = hit;
            }
        }
        return out;
    }

    /**
     * Segmentasi vegetasi daun selada nyata berbasis Excess Green Index (ExG = 2G - R - B)
     * + peta 5 warna kondisi daun nyata (sehat, kuning, nekrosis, bercak gelap, lubang internal).
     */
    function segmentLettuceLeaf(rgba, w, h, origW, origH) {
        const total = w * h;
        const exg = new Float32Array(total);
        let lumSum = 0;
        let posCount = 0;
        let posSum = 0;

        for (let i = 0; i < total; i++) {
            const o = i * 4;
            const r = rgba[o];
            const g = rgba[o + 1];
            const b = rgba[o + 2];
            lumSum += 0.299 * r + 0.587 * g + 0.114 * b;
            const e = 2 * g - r - b;
            exg[i] = e;
            if (e > 0 && g > r && g > b) {
                posCount++;
                posSum += e;
            }
        }

        const meanLum = total ? (lumSum / total) : 0;
        let threshold = 15.0;
        if (posCount >= 100) {
            const meanPos = posSum / posCount;
            let varSum = 0;
            for (let i = 0; i < total; i++) {
                const o = i * 4;
                const e = exg[i];
                if (e > 0 && rgba[o + 1] > rgba[o] && rgba[o + 1] > rgba[o + 2]) {
                    const d = e - meanPos;
                    varSum += d * d;
                }
            }
            const stdPos = Math.sqrt(varSum / posCount);
            threshold = Math.max(12.0, Math.min(45.0, meanPos - 0.5 * stdPos));
        }

        const rawMask = new Uint8Array(total);
        for (let i = 0; i < total; i++) {
            const o = i * 4;
            if (exg[i] >= threshold && rgba[o + 1] > rgba[o] && rgba[o + 1] > rgba[o + 2]) {
                rawMask[i] = 1;
            }
        }

        // Opening 3x3 (hapus noise bintik) + Closing 3x3 (sambungkan celah tulang daun)
        const opened = morphPass(morphPass(rawMask, w, h, true), w, h, false);
        const mask = morphPass(morphPass(opened, w, h, false), w, h, true);

        let leafAreaPx = 0;
        let leafExgSum = 0;
        let xMin = w, xMax = -1, yMin = h, yMax = -1;
        const rowLeft = new Int32Array(h).fill(w);
        const rowRight = new Int32Array(h).fill(-1);
        const colTop = new Int32Array(w).fill(h);
        const colBot = new Int32Array(w).fill(-1);

        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) {
                const idx = row + x;
                if (mask[idx]) {
                    leafAreaPx++;
                    leafExgSum += exg[idx];
                    if (x < xMin) xMin = x;
                    if (x > xMax) xMax = x;
                    if (y < yMin) yMin = y;
                    if (y > yMax) yMax = y;
                    if (x < rowLeft[y]) rowLeft[y] = x;
                    if (x > rowRight[y]) rowRight[y] = x;
                    if (y < colTop[x]) colTop[x] = y;
                    if (y > colBot[x]) colBot[x] = y;
                }
            }
        }

        const greenIndexPct = total ? (leafAreaPx / total) * 100 : 0;
        const meanLeafExg = leafAreaPx ? (leafExgSum / leafAreaPx) : 0;
        const scaleX = origW && w ? (origW / w) : 1;
        const workWidthPx = xMax >= xMin ? (xMax - xMin + 1) : 0;
        const leafWidthPx = workWidthPx > 0 ? Math.round(workWidthPx * scaleX) : 0;

        let rejectReason = '';
        if (meanLum < DET_MIN_LUM) {
            rejectReason = `Citra terlalu gelap (luminansi ${meanLum.toFixed(1)} < ${DET_MIN_LUM}).`;
        } else if (greenIndexPct < DET_MIN_GREEN_PCT || leafAreaPx < DET_MIN_AREA_PX || workWidthPx < DET_MIN_WIDTH_PX) {
            rejectReason = `Indeks hijau daun ${greenIndexPct.toFixed(1)}% di bawah ambang vegetasi nyata (${DET_MIN_GREEN_PCT}%); objek tidak terdeteksi sebagai daun selada keriting.`;
        }
        const isLettuce = !rejectReason;

        // Klasifikasi piksel nyata 5 warna kondisi daun (1=sehat, 2=kuning, 3=nekrosis, 4=bercak gelap, 5=lubang)
        const conditionMap = new Uint8Array(total);
        const conditionCounts = { healthy: 0, yellow: 0, necrosis: 0, spot: 0, hole: 0 };
        if (leafAreaPx > 0) {
            for (let y = 0; y < h; y++) {
                const row = y * w;
                const rl = rowLeft[y];
                const rr = rowRight[y];
                const rowSpan = rr - rl;
                for (let x = 0; x < w; x++) {
                    const idx = row + x;
                    const isGreenMask = mask[idx] === 1;
                    const inInterior = isLettuce && leafAreaPx >= DET_MIN_AREA_PX &&
                        rr >= rl && x >= rl && x <= rr &&
                        colBot[x] >= colTop[x] && y >= colTop[x] && y <= colBot[x];
                    if (!isGreenMask && !inInterior) continue;

                    const strictlyEnclosed = inInterior &&
                        rowSpan >= 6 && x >= rl + 2 && x <= rr - 2 &&
                        (colBot[x] - colTop[x]) >= 6 && y >= colTop[x] + 2 && y <= colBot[x] - 2;

                    const o = idx * 4;
                    const r = rgba[o];
                    const g = rgba[o + 1];
                    const b = rgba[o + 2];
                    const l = 0.299 * r + 0.587 * g + 0.114 * b;

                    let code = 0;
                    if ((r >= 70 && r > g * 1.85 && r > b * 1.4 && l < 135) ||
                        (!isGreenMask && strictlyEnclosed && l >= 12 && l < 46 && r >= g * 0.95)) {
                        code = 4;
                        conditionCounts.spot++;
                    } else if ((isGreenMask && r >= g * 0.80 && b < g * 0.68 && l >= 70) ||
                        (!isGreenMask && r >= 120 && g >= 105 && r <= g * 1.32 && g >= r * 0.72 && b < Math.min(r, g) * 0.68)) {
                        code = 2;
                        conditionCounts.yellow++;
                    } else if (!isGreenMask && r >= 85 && g >= 48 && r > g * 1.15 && r <= g * 1.85 && g > b * 1.25 && b < 110 && l >= 45 && l <= 165) {
                        code = 3;
                        conditionCounts.necrosis++;
                    } else if (isGreenMask) {
                        code = 1;
                        conditionCounts.healthy++;
                    } else if (strictlyEnclosed) {
                        code = 5;
                        conditionCounts.hole++;
                    }
                    conditionMap[idx] = code;
                }
            }
        }

        const classifiedTotal = conditionCounts.healthy + conditionCounts.yellow + conditionCounts.necrosis + conditionCounts.spot + conditionCounts.hole;
        const toPct = n => (classifiedTotal ? (n / classifiedTotal) * 100 : 0);
        const conditionPct = {
            healthy: toPct(conditionCounts.healthy),
            yellow: toPct(conditionCounts.yellow),
            necrosis: toPct(conditionCounts.necrosis),
            spot: toPct(conditionCounts.spot),
            hole: toPct(conditionCounts.hole)
        };

        return {
            workW: w,
            workH: h,
            origW: origW || w,
            origH: origH || h,
            mask,
            conditionMap,
            conditionCounts,
            conditionPct,
            meanLum,
            threshold,
            leafAreaPx,
            greenIndexPct,
            meanLeafExg,
            workWidthPx,
            leafWidthPx,
            bbox: xMax >= xMin ? [xMin, yMin, xMax, yMax] : [0, 0, 0, 0],
            isLettuce,
            rejectReason
        };
    }

    const COND_PALETTE = {
        1: [34, 197, 94],    // Hijau sehat (#22c55e)
        2: [234, 179, 8],    // Kuning menguning (#eab308)
        3: [194, 120, 56],   // Cokelat nekrosis (#c27838)
        4: [239, 68, 68],    // Merah bercak gelap (#ef4444)
        5: [56, 189, 248]    // Biru lubang (#38bdf8)
    };

    function renderSegmentationCanvas(canvas, sourceEl, seg, pxPerCm) {
        if (!canvas || !seg || typeof canvas.getContext !== 'function') return;
        const w = seg.workW;
        const h = seg.workH;
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.clearRect(0, 0, w, h);
        if (sourceEl) ctx.drawImage(sourceEl, 0, 0, w, h);

        const imgData = ctx.getImageData(0, 0, w, h);
        const d = imgData.data;
        const cmap = seg.conditionMap || seg.mask;

        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) {
                const idx = row + x;
                const code = cmap[idx];
                const o = idx * 4;
                if (!code) {
                    d[o] = Math.round(d[o] * 0.48);
                    d[o + 1] = Math.round(d[o + 1] * 0.48);
                    d[o + 2] = Math.round(d[o + 2] * 0.48);
                    continue;
                }
                const rgb = COND_PALETTE[code] || COND_PALETTE[1];
                const isEdge = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
                    !cmap[idx - 1] || !cmap[idx + 1] || !cmap[idx - w] || !cmap[idx + w];
                if (isEdge) {
                    d[o] = rgb[0];
                    d[o + 1] = rgb[1];
                    d[o + 2] = rgb[2];
                    d[o + 3] = 255;
                } else {
                    d[o] = Math.round(d[o] * 0.30 + rgb[0] * 0.70);
                    d[o + 1] = Math.round(d[o + 1] * 0.30 + rgb[1] * 0.70);
                    d[o + 2] = Math.round(d[o + 2] * 0.30 + rgb[2] * 0.70);
                }
            }
        }
        ctx.putImageData(imgData, 0, 0);

        if (seg.isLettuce && seg.bbox[2] > seg.bbox[0]) {
            const [x0, y0, x1, y1] = seg.bbox;
            const bw = x1 - x0 + 1;
            const bh = y1 - y0 + 1;
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2;
            ctx.strokeRect(x0 + 0.5, y0 + 0.5, bw, bh);

            const cmTxt = (seg.leafWidthPx / pxPerCm).toFixed(1);
            const label = `Lebar: ${seg.leafWidthPx} px (${cmTxt} cm)`;
            ctx.font = '600 11px monospace';
            const tw = ctx.measureText(label).width;
            const bx = Math.max(2, Math.min(w - tw - 12, x0));
            const by = y0 >= 22 ? y0 - 20 : Math.min(h - 20, y0 + 4);
            ctx.fillStyle = '#090d16';
            ctx.fillRect(bx, by, tw + 10, 18);
            ctx.fillStyle = '#f1f5f9';
            ctx.fillText(label, bx + 5, by + 13);
        }
    }

    function loadTFScriptForDetector() {
        if (window.tf) return Promise.resolve(window.tf);
        if (!det.tfPromise) {
            det.tfPromise = new Promise((resolve, reject) => {
                const s = document.createElement('script');
                let settled = false;
                const fail = msg => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(tid);
                    det.tfPromise = null;
                    reject(new Error(msg));
                };
                const tid = setTimeout(() => fail('Waktu muat TensorFlow.js habis.'), 15000);
                s.src = DET_TF_URL;
                s.async = true;
                s.crossOrigin = 'anonymous';
                s.onload = () => {
                    if (settled) return;
                    if (window.tf) {
                        settled = true;
                        clearTimeout(tid);
                        resolve(window.tf);
                    } else {
                        fail('TensorFlow.js gagal diinisialisasi.');
                    }
                };
                s.onerror = () => fail('Gagal memuat TensorFlow.js. Periksa koneksi internet.');
                document.head.appendChild(s);
            });
        }
        return det.tfPromise;
    }

    async function ensureDetectorModel() {
        if (det.model) return det.model;
        if (!det.modelPromise) {
            det.modelPromise = (async () => {
                try {
                    const clsResp = await fetch(DET_CLASSES_URL, { cache: 'no-store' });
                    if (clsResp && clsResp.ok) {
                        const clsJson = await clsResp.json();
                        if (Array.isArray(clsJson) && clsJson.length === 3) {
                            det.classNames = clsJson.map(s => String(s));
                        }
                    }
                } catch (_) {}

                const tf = await loadTFScriptForDetector();
                await tf.ready();

                // Deteksi WebGL software (SwiftShader/llvmpipe) atau shader bermasalah; beralih bersih ke CPU sebelum memuat model.
                if (tf.getBackend && tf.getBackend() === 'webgl') {
                    let useCpu = false;
                    try {
                        const probeCanvas = document.createElement('canvas');
                        const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
                        const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
                        const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
                        if (!gl || /swiftshader|llvmpipe|software|mesa offscreen/i.test(renderer)) {
                            useCpu = true;
                        }
                    } catch (_) {
                        useCpu = true;
                    }
                    if (!useCpu) {
                        try {
                            tf.tidy(() => {
                                const x = tf.zeros([1, 8, 8, 3]);
                                const k = tf.zeros([3, 3, 3, 1]);
                                x.depthwiseConv2d(k, 1, 'same').dataSync();
                            });
                        } catch (_) {
                            useCpu = true;
                        }
                    }
                    if (useCpu) {
                        await tf.setBackend('cpu');
                        await tf.ready();
                    }
                }

                const loaded = await tf.loadLayersModel(DET_MODEL_URL);
                det.model = loaded;
                det.backend = tf.getBackend ? tf.getBackend() : 'tfjs';
                return loaded;
            })().catch(err => {
                det.modelPromise = null;
                throw err;
            });
        }
        return det.modelPromise;
    }

    async function runMobileNetInference(sourceEl) {
        const tf = await loadTFScriptForDetector();
        const c224 = document.createElement('canvas');
        c224.width = 224;
        c224.height = 224;
        const ctx = c224.getContext('2d');
        ctx.drawImage(sourceEl, 0, 0, 224, 224);

        const execOnce = async () => {
            const model = await ensureDetectorModel();
            let input = null;
            let pred = null;
            try {
                input = tf.tidy(() => tf.browser.fromPixels(c224).toFloat().div(127.5).sub(1.0).expandDims(0));
                pred = model.predict(input);
                const raw = Array.from(await pred.data());
                if (raw.length !== det.classNames.length || raw.some(v => !Number.isFinite(v))) {
                    throw new Error('Output probabilitas MobileNetV2 tidak valid.');
                }
                const sum = raw.reduce((a, b) => a + Math.max(0, b), 0) || 1;
                const probs = {};
                det.classNames.forEach((cls, idx) => {
                    probs[cls] = Math.max(0, raw[idx]) / sum;
                });
                return probs;
            } finally {
                if (input && typeof input.dispose === 'function') input.dispose();
                if (pred && typeof pred.dispose === 'function') pred.dispose();
            }
        };

        try {
            return await execOnce();
        } catch (err) {
            if (tf.getBackend && tf.getBackend() !== 'cpu') {
                if (det.model && typeof det.model.dispose === 'function') det.model.dispose();
                det.model = null;
                det.modelPromise = null;
                await tf.setBackend('cpu');
                await tf.ready();
                return await execOnce();
            }
            throw err;
        }
    }

    function renderDetectorMetricsAndBars() {
        const pxPerCm = getDetPxPerCm();
        if ($('#detCalibNote')) {
            $('#detCalibNote').textContent = `Default 40 px/cm · lebar (cm) = lebar (px) ÷ ${pxPerCm} px/cm`;
        }

        const hasFile = Boolean(det.lastSourceName);
        if ($('#detFileMeta')) $('#detFileMeta').hidden = !hasFile;
        if ($('#detFileName')) $('#detFileName').textContent = hasFile ? det.lastSourceName : '--';
        if ($('#detFileSize')) $('#detFileSize').textContent = det.lastFileSizeTxt || '--';

        const seg = det.lastSeg;
        const probs = det.lastProbs;
        const speciesCard = $('#detSpeciesCard');

        if (!seg) {
            if (speciesCard) {
                speciesCard.classList.toggle('is-valid', false);
                speciesCard.classList.toggle('is-rejected', false);
            }
            setBadge($('#detSpeciesBadge'), 'Menunggu', 'muted');
            if ($('#detSpeciesName')) $('#detSpeciesName').textContent = 'Menunggu citra';
            if ($('#detSpeciesLatin')) $('#detSpeciesLatin').textContent = 'Unggah foto daun untuk verifikasi';
            if ($('#detSpeciesMeta')) $('#detSpeciesMeta').textContent = 'Indeks hijau: --';

            if ($('#detWidthCmBig')) $('#detWidthCmBig').textContent = '-- cm';
            if ($('#detWidthFormula')) $('#detWidthFormula').textContent = `-- px ÷ ${pxPerCm} px/cm = -- cm`;

            renderDetectorProbBars(null, null, null);
            return;
        }

        let topCls = null;
        if (seg.isLettuce && probs) {
            let bestK = det.classNames[0];
            let bestV = -1;
            det.classNames.forEach(k => {
                if ((probs[k] || 0) > bestV) {
                    bestV = probs[k] || 0;
                    bestK = k;
                }
            });
            topCls = bestK;
        }

        if (seg.isLettuce) {
            if (speciesCard) {
                speciesCard.classList.toggle('is-valid', true);
                speciesCard.classList.toggle('is-rejected', false);
            }
            const healthyPct = seg.conditionPct ? seg.conditionPct.healthy.toFixed(0) : '0';
            setBadge($('#detSpeciesBadge'), 'Terverifikasi', 'ok');
            if ($('#detSpeciesName')) $('#detSpeciesName').textContent = 'Selada Keriting';
            if ($('#detSpeciesLatin')) $('#detSpeciesLatin').textContent = 'Lactuca sativa var. crispa';
            if ($('#detSpeciesMeta')) $('#detSpeciesMeta').textContent = `Indeks hijau ${seg.greenIndexPct.toFixed(1)}% · sehat ${healthyPct}%`;

            const cmVal = (seg.leafWidthPx / pxPerCm).toFixed(1);
            if ($('#detWidthCmBig')) $('#detWidthCmBig').textContent = `${cmVal} cm`;
            if ($('#detWidthFormula')) $('#detWidthFormula').textContent = `${seg.leafWidthPx} px ÷ ${pxPerCm} px/cm = ${cmVal} cm`;
        } else {
            if (speciesCard) {
                speciesCard.classList.toggle('is-valid', false);
                speciesCard.classList.toggle('is-rejected', true);
            }
            setBadge($('#detSpeciesBadge'), 'Ditolak', 'err');
            if ($('#detSpeciesName')) $('#detSpeciesName').textContent = 'Bukan Daun Selada';
            if ($('#detSpeciesLatin')) $('#detSpeciesLatin').textContent = 'Objek non-selada / tidak terdeteksi';
            if ($('#detSpeciesMeta')) $('#detSpeciesMeta').textContent = `Indeks hijau ${seg.greenIndexPct.toFixed(1)}% (min. ${DET_MIN_GREEN_PCT}%)`;

            if ($('#detWidthCmBig')) $('#detWidthCmBig').textContent = '-- cm';
            if ($('#detWidthFormula')) $('#detWidthFormula').textContent = `-- px ÷ ${pxPerCm} px/cm = -- cm`;
        }

        renderDetectorProbBars(seg, probs, topCls);

        if ($('#detSegCanvas') && det.lastSource && !$('#detSegCanvas').hidden) {
            renderSegmentationCanvas($('#detSegCanvas'), det.lastSource, seg, pxPerCm);
        }
    }

    function renderDetectorProbBars(seg, probs, topCls) {
        const list = $('#detProbList');
        if (!list) return;
        list.textContent = '';

        const ordered = [
            ['masa_pertumbuhan', 'Masa Pertumbuhan', '1–20 HST', 'info'],
            ['mendekati_panen', 'Mendekati Panen', '21–35 HST', 'warn'],
            ['siap_panen', 'Siap Panen', '36–42 HST', 'ok']
        ];

        ordered.forEach(([key, label, hstRange, tone]) => {
            const hasProb = Boolean(seg && seg.isLettuce && probs && Number.isFinite(probs[key]));
            const pct = hasProb ? Math.max(0, Math.min(100, probs[key] * 100)) : 0;
            const isTop = Boolean(hasProb && topCls === key);

            const col = document.createElement('div');
            col.className = 'vbar-col' + (isTop ? ' is-top' : '');
            col.setAttribute('role', 'listitem');

            const pctEl = document.createElement('b');
            pctEl.className = 'vbar-pct';
            pctEl.textContent = hasProb ? `${pct.toFixed(1)}%` : '--';

            const track = document.createElement('div');
            track.className = 'vbar-track';
            const fill = document.createElement('span');
            fill.className = 'vbar-fill ' + (hasProb ? tone : 'muted');
            fill.style.height = `${pct.toFixed(1)}%`;
            track.appendChild(fill);

            const nameEl = document.createElement('span');
            nameEl.className = 'vbar-name';
            nameEl.textContent = label;

            const hstEl = document.createElement('small');
            hstEl.className = 'vbar-hst';
            hstEl.textContent = hstRange;

            col.appendChild(pctEl);
            col.appendChild(track);
            col.appendChild(nameEl);
            col.appendChild(hstEl);
            list.appendChild(col);
        });
    }

    function resetDetector() {
        det.reqToken++;
        if (det.objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            try { URL.revokeObjectURL(det.objectUrl); } catch (_) {}
        }
        det.objectUrl = '';
        det.lastSource = null;
        det.lastSeg = null;
        det.lastProbs = null;
        det.lastSourceName = '';
        det.lastFileSizeTxt = '';

        if ($('#detFileInput')) $('#detFileInput').value = '';
        if ($('#detOrigImg')) {
            $('#detOrigImg').removeAttribute('src');
            $('#detOrigImg').hidden = true;
        }
        if ($('#detOrigEmpty')) $('#detOrigEmpty').hidden = false;
        if ($('#detSegCanvas')) {
            const ctx = typeof $('#detSegCanvas').getContext === 'function' ? $('#detSegCanvas').getContext('2d') : null;
            if (ctx) ctx.clearRect(0, 0, $('#detSegCanvas').width, $('#detSegCanvas').height);
            $('#detSegCanvas').hidden = true;
        }
        if ($('#detSegEmpty')) $('#detSegEmpty').hidden = false;
        if ($('#detReset')) $('#detReset').disabled = true;
        setBadge($('#detStatusBadge'), 'Siap', 'muted');
        if ($('#detMsg')) $('#detMsg').textContent = 'Unggah foto selada keriting untuk memulai segmentasi 5 warna daun dan klasifikasi MobileNetV2.';
        if ($('#detSummary')) $('#detSummary').textContent = 'Model MobileNetV2 (3 kelas fase pertumbuhan) dimuat otomatis saat analisis pertama dijalankan.';
        renderDetectorMetricsAndBars();
    }

    async function analyzeLettuceSource(sourceEl, origUrl, sourceName, origW, origH, fileSizeTxt) {
        const token = ++det.reqToken;
        det.lastSource = sourceEl;
        det.lastSeg = null;
        det.lastProbs = null;
        det.lastSourceName = sourceName || 'Citra selada';
        det.lastFileSizeTxt = fileSizeTxt || `${origW || 320}×${origH || 240} px`;

        if ($('#detFileMeta')) $('#detFileMeta').hidden = false;
        if ($('#detFileName')) $('#detFileName').textContent = det.lastSourceName;
        if ($('#detFileSize')) $('#detFileSize').textContent = det.lastFileSizeTxt;

        if ($('#detOrigImg')) {
            if (origUrl) $('#detOrigImg').src = origUrl;
            $('#detOrigImg').hidden = false;
        }
        if ($('#detOrigEmpty')) $('#detOrigEmpty').hidden = true;
        if ($('#detReset')) $('#detReset').disabled = false;

        setBadge($('#detStatusBadge'), 'Menganalisis…', 'warn');
        if ($('#detMsg')) $('#detMsg').textContent = `Menjalankan segmentasi 5 warna daun pada ${det.lastSourceName}…`;

        // Buat kanvas kerja maks 320px untuk segmentasi cepat & konsisten
        const maxSide = 320;
        const scale = Math.min(1, maxSide / Math.max(origW || 320, origH || 240));
        const workW = Math.max(32, Math.round((origW || 320) * scale));
        const workH = Math.max(32, Math.round((origH || 240) * scale));
        const workCanvas = document.createElement('canvas');
        workCanvas.width = workW;
        workCanvas.height = workH;
        const wCtx = workCanvas.getContext('2d');
        wCtx.drawImage(sourceEl, 0, 0, workW, workH);
        const rgba = wCtx.getImageData(0, 0, workW, workH).data;

        const seg = segmentLettuceLeaf(rgba, workW, workH, origW || workW, origH || workH);
        if (token !== det.reqToken) return;
        det.lastSeg = seg;

        if ($('#detSegCanvas')) {
            renderSegmentationCanvas($('#detSegCanvas'), sourceEl, seg, getDetPxPerCm());
            $('#detSegCanvas').hidden = false;
        }
        if ($('#detSegEmpty')) $('#detSegEmpty').hidden = true;

        // Gerbang validasi non-selada jujur: jangan paksakan softmax 3-kelas bila citra bukan daun selada
        if (!seg.isLettuce) {
            setBadge($('#detStatusBadge'), 'Bukan Daun Selada', 'err');
            if ($('#detMsg')) $('#detMsg').textContent = seg.rejectReason;
            if ($('#detSummary')) {
                $('#detSummary').textContent = 'Inferensi fase 3-kelas MobileNetV2 tidak dijalankan karena gerbang segmentasi ExG tidak mendeteksi vegetasi daun selada yang valid.';
            }
            renderDetectorMetricsAndBars();
            return;
        }

        renderDetectorMetricsAndBars();
        if ($('#detMsg')) {
            $('#detMsg').textContent = det.model
                ? 'Menjalankan inferensi MobileNetV2 224×224…'
                : 'Memuat bobot MobileNetV2 (models/tfjs/model.json) lalu menjalankan inferensi…';
        }

        try {
            const probs = await runMobileNetInference(sourceEl);
            if (token !== det.reqToken) return;
            det.lastProbs = probs;

            let bestK = det.classNames[0];
            let bestV = -1;
            det.classNames.forEach(k => {
                if ((probs[k] || 0) > bestV) {
                    bestV = probs[k] || 0;
                    bestK = k;
                }
            });
            const cObj = CLASSES[bestK] || { label: bestK, tone: 'info', desc: '' };
            setBadge($('#detStatusBadge'), `${cObj.label} (${(bestV * 100).toFixed(1)}%)`, cObj.tone);
            if ($('#detMsg')) {
                $('#detMsg').textContent = `Selesai menganalisis ${det.lastSourceName} dengan MobileNetV2 224×224 (${det.backend || 'tfjs'}).`;
            }
            if ($('#detSummary')) {
                const cmVal = (seg.leafWidthPx / getDetPxPerCm()).toFixed(1);
                $('#detSummary').textContent = `${cObj.label}: ${cObj.desc}. Indeks hijau ${seg.greenIndexPct.toFixed(1)}% dengan estimasi lebar daun ${seg.leafWidthPx} px (${cmVal} cm).`;
            }
            renderDetectorMetricsAndBars();
        } catch (err) {
            if (token !== det.reqToken) return;
            setBadge($('#detStatusBadge'), 'Inferensi Gagal', 'err');
            const errMsg = err && err.message ? err.message : 'kesalahan tidak diketahui';
            if ($('#detMsg')) $('#detMsg').textContent = `Segmentasi daun selesai, namun inferensi MobileNetV2 gagal: ${errMsg}`;
            if ($('#detSummary')) $('#detSummary').textContent = 'Pastikan koneksi ke TensorFlow.js dan berkas models/tfjs/model.json tersedia lalu unggah ulang atau tekan Hapus.';
            renderDetectorMetricsAndBars();
        }
    }

    async function handleDetectorFile(file) {
        if (!file) return;
        const maxBytes = 4500000;
        if (file.size > maxBytes) {
            setBadge($('#detStatusBadge'), 'File terlalu besar', 'err');
            if ($('#detMsg')) $('#detMsg').textContent = 'Ukuran gambar melebihi batas maksimal 4,5 MB.';
            toast('Ukuran gambar maksimal 4,5 MB');
            return;
        }
        let bytes = new Uint8Array(0);
        try {
            if (typeof file.arrayBuffer === 'function') {
                bytes = new Uint8Array(await file.arrayBuffer());
            } else if (file.bytes instanceof Uint8Array) {
                bytes = file.bytes;
            }
        } catch (_) {
            bytes = new Uint8Array(0);
        }

        const fmtCheck = GS.detectImageFormat(bytes);
        if (!fmtCheck.ok) {
            setBadge($('#detStatusBadge'), 'Format ditolak', 'err');
            if ($('#detMsg')) $('#detMsg').textContent = fmtCheck.error || 'Format gambar harus JPG, PNG, atau WEBP valid.';
            toast('Format gambar tidak valid');
            return;
        }

        if (det.objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            try { URL.revokeObjectURL(det.objectUrl); } catch (_) {}
        }
        const blobUrl = URL.createObjectURL(new Blob([bytes], { type: fmtCheck.contentType }));
        det.objectUrl = blobUrl;

        const img = new Image();
        img.onload = () => {
            const nw = img.naturalWidth || img.width || 320;
            const nh = img.naturalHeight || img.height || 240;
            if (nw < 64 || nh < 64) {
                setBadge($('#detStatusBadge'), 'Resolusi terlalu kecil', 'err');
                if ($('#detMsg')) $('#detMsg').textContent = `Resolusi gambar (${nw}×${nh} px) di bawah minimum 64×64 px.`;
                return;
            }
            const sizeTxt = `${fmtBytes(file.size || bytes.length)} · ${nw}×${nh} px`;
            analyzeLettuceSource(img, blobUrl, file.name || 'foto-selada', nw, nh, sizeTxt);
        };
        img.onerror = () => {
            setBadge($('#detStatusBadge'), 'Gambar rusak', 'err');
            if ($('#detMsg')) $('#detMsg').textContent = 'File gambar rusak atau gagal didekode oleh browser.';
        };
        img.src = blobUrl;
    }

    function analyzeCameraSnapshot() {
        const img = $('#camImg');
        if (!img || img.hidden || !img.getAttribute('src')) {
            toast('Ambil snapshot atau hubungkan kamera terlebih dahulu');
            return;
        }
        const nw = img.naturalWidth || img.width || 0;
        const nh = img.naturalHeight || img.height || 0;
        if (nw < 64 || nh < 64) {
            toast('Frame kamera belum siap dianalisis');
            return;
        }
        try {
            const probe = document.createElement('canvas');
            probe.width = nw;
            probe.height = nh;
            const pCtx = probe.getContext('2d');
            pCtx.drawImage(img, 0, 0, nw, nh);
            // Uji akses piksel untuk mendeteksi CORS tainted canvas secara jujur
            pCtx.getImageData(0, 0, 1, 1);
            const dataUrl = probe.toDataURL('image/png');
            analyzeLettuceSource(probe, dataUrl, 'Snapshot ESP32-CAM', nw, nh, `${nw}×${nh} px · HTTP LAN`);
        } catch (_) {
            setBadge($('#detStatusBadge'), 'Diblokir CORS', 'warn');
            if ($('#detMsg')) {
                $('#detMsg').textContent = 'Snapshot kamera ESP32-CAM tidak mengirim header CORS sehingga piksel tidak dapat dibaca browser. Simpan foto dari portal kamera lalu unggah ke area deteksi.';
            }
            toast('Snapshot diblokir CORS; unggah foto secara manual');
        }
    }

    window.LettuceDetector = {
        segmentLettuceLeaf,
        reset: resetDetector,
        getCalibrationPxPerCm: getDetPxPerCm
    };

    function renderCamera() {
        updateCamPortalInfo($('#camIp') ? $('#camIp').value : (Cfg.get().camIp || ''));
        renderCamNodeMeta();
        renderDetectorMetricsAndBars();
    }

    function bindCamera() {
        $('#camIp').value = Cfg.get().camIp || '';
        updateCamPortalInfo($('#camIp').value);
        setSeg($('#segCam'), cam.mode);
        if (location.protocol === 'https:') $('#camHint').hidden = false;
        $('#camGo').addEventListener('click', camStart);
        $('#camOff').addEventListener('click', () => camStop());
        $('#camIp').addEventListener('input', () => {
            setCamError('');
            updateCamPortalInfo($('#camIp').value);
        });
        $('#camIp').addEventListener('keydown', e => { if (e.key === 'Enter') camStart(); });
        if ($('#camPortalCopy')) {
            $('#camPortalCopy').addEventListener('click', async () => {
                const safe = buildSafePortalUrl($('#camIp') ? $('#camIp').value : (Cfg.get().camIp || ''));
                if (!safe) {
                    toast('Masukkan IP kamera valid terlebih dahulu');
                    return;
                }
                const ok = await copyTextSafe(safe.url);
                toast(ok ? 'URL portal kamera disalin' : 'Browser menolak akses clipboard');
            });
        }
        $('#segCam').addEventListener('click', e => {
            const b = e.target.closest('button');
            if (!b) return;
            cam.mode = b.dataset.v;
            setSeg($('#segCam'), cam.mode);
            if (cam.running) camStart();
        });
        if ($('#camSnap')) {
            $('#camSnap').addEventListener('click', () => {
                const host = Sec.isValidCameraHost($('#camIp').value);
                if (!host) {
                    setBadge($('#camBadge'), 'IP tidak valid', 'err');
                    setCamError('Format IP/host tidak valid. Gunakan contoh: 192.168.1.50 atau esp32cam.local');
                    camShow('Alamat IP/host kamera tidak valid.');
                    return;
                }
                setCamError('');
                Cfg.get().camIp = host;
                Cfg.save();
                updateCamPortalInfo(host);
                camStop();
                const snapToken = ++cam.reqToken;
                setBadge($('#camBadge'), 'Mengambil snapshot…', 'warn');
                camShow('Mengambil snapshot…');
                const img = $('#camImg');
                const snapFail = () => {
                    if (snapToken !== cam.reqToken) return;
                    clearTimeout(cam.connectTimer);
                    cam.connectTimer = null;
                    img.onload = null;
                    img.onerror = null;
                    img.removeAttribute('src');
                    if ($('#detFromCam')) $('#detFromCam').disabled = true;
                    setBadge($('#camBadge'), 'Gagal', 'err');
                    const httpsNote = location.protocol === 'https:'
                        ? ' Halaman HTTPS memblokir kamera HTTP lokal; buka lewat HTTP LAN.'
                        : ' Pastikan ESP32-CAM menyala dan satu jaringan Wi-Fi.';
                    camShow('Gagal mengambil snapshot.' + httpsNote);
                };
                cam.connectTimer = setTimeout(snapFail, 10000);
                img.onload = () => {
                    if (snapToken !== cam.reqToken) return;
                    clearTimeout(cam.connectTimer);
                    cam.connectTimer = null;
                    setBadge($('#camBadge'), 'Snapshot', 'ok');
                    $('#camMsg').hidden = true;
                    img.hidden = false;
                    if ($('#detFromCam')) $('#detFromCam').disabled = false;
                };
                img.onerror = snapFail;
                img.src = `http://${host}/capture?t=${Date.now()}`;
            });
        }
        if ($('#detFromCam')) {
            $('#detFromCam').addEventListener('click', analyzeCameraSnapshot);
        }
        if ($('#camFull')) {
            $('#camFull').addEventListener('click', () => {
                const v = $('#camView');
                if (document.fullscreenElement) {
                    if (typeof document.exitFullscreen === 'function') {
                        document.exitFullscreen().catch(() => {});
                    }
                    return;
                }
                if (v && typeof v.requestFullscreen === 'function') {
                    v.requestFullscreen().catch(() => {});
                }
            });
        }

        // Deteksi Kematangan Selada bindings
        if ($('#detFileInput')) {
            $('#detFileInput').addEventListener('change', async e => {
                const f = e.target.files && e.target.files[0];
                if (f) await handleDetectorFile(f);
            });
        }
        if ($('#detDropzone')) {
            const dz = $('#detDropzone');
            dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
            dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
            dz.addEventListener('drop', async e => {
                e.preventDefault();
                dz.classList.remove('dragover');
                const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
                if (f) await handleDetectorFile(f);
            });
        }
        if ($('#detPxPerCm')) {
            $('#detPxPerCm').addEventListener('input', () => {
                renderDetectorMetricsAndBars();
            });
        }
        if ($('#detReset')) {
            $('#detReset').addEventListener('click', () => {
                resetDetector();
                toast('Hasil deteksi dihapus');
            });
        }
        resetDetector();
        if ($('#detFromCam')) $('#detFromCam').disabled = true;
    }

    // Prediksi LSTM (satu-satunya tempat data prediksi tampil)
    let fcToken = 0;
    let fcSig = '';
    let fcTraining = false;

    function renderForecastCards(list) {
        const wrap = $('#fcCards');
        wrap.textContent = '';
        for (let i = 0; i < FC.HORIZON; i++) {
            const d = list ? list[i] : null;
            const card = document.createElement('div');
            card.className = 'fc';
            const title = document.createElement('small');
            title.textContent = d ? `Hari +${i + 1} · ${fmtDay(d.t)}` : `Hari +${i + 1}`;
            const val = document.createElement('b');
            val.textContent = d ? d.width.toFixed(1) + ' px' : '--';
            const stage = document.createElement('span');
            const label = d && d.stage !== null ? AI.stageLabel(d.stage) : null;
            const key = label ? Object.keys(CLASSES).find(k => CLASSES[k].ord === d.stage) : null;
            setBadge(stage, label || 'Menunggu', key ? CLASSES[key].tone : 'muted');
            card.appendChild(title);
            card.appendChild(val);
            card.appendChild(stage);
            wrap.appendChild(card);
        }
    }

    function setProgress(have, text) {
        const pct = Math.min(100, Math.round((have / FC.MIN_DAYS) * 100));
        const bar = $('#fcProgress');
        bar.style.width = pct + '%';
        if (bar.parentElement) bar.parentElement.setAttribute('aria-valuenow', String(pct));
        $('#fcProgressText').textContent = text;
    }

    function drawForecastChart(res, daily) {
        const host = $('#chForecast');
        if (!res || !res.ok) {
            const pts = daily.map(d => [d.t, d.width]);
            drawChart(host, {
                label: 'Riwayat lebar daun harian',
                series: [{ label: 'Lebar daun', color: 'var(--accent)', pts: pts }],
                floor0: true, unit: ' px', xFmt: fmtDay,
                empty: 'NO DATA · belum ada deret harian lebar daun',
                readout: $('#roForecast')
            });
            return;
        }
        const hist = res.history.map(d => [d.t, d.width]);
        const lastH = hist[hist.length - 1];
        const fut = [lastH].concat(res.forecast.map(d => [d.t, d.width]));
        drawChart(host, {
            label: 'Riwayat dan prediksi lebar daun',
            series: [
                { label: 'Riwayat', color: 'var(--accent)', pts: hist },
                { label: 'Prediksi', color: 'var(--amber)', pts: fut, dash: true }
            ],
            floor0: true, unit: ' px', xFmt: fmtDay,
            readout: $('#roForecast'),
            defaultReadout: 'Garis solid = observasi nyata · garis putus-putus = prediksi LSTM'
        });
    }

    async function renderForecast(force) {
        const daily = GS.daily();
        const sig = JSON.stringify(daily.map(d => [d.day, Math.round(d.width * 10), d.stage]));
        const have = daily.length;
        const btnRetrain = $('#fcRetrain');

        if (have < FC.MIN_DAYS) {
            fcToken++;
            fcSig = '';
            lastForecast = null;
            if (btnRetrain) btnRetrain.disabled = true;
            setBadge($('#fcBadge'), 'Menunggu data', 'muted');
            setProgress(have, `Data lebar daun harian: ${have} dari minimal ${FC.MIN_DAYS} hari.`);
            $('#fcProgressWrap').hidden = false;
            renderForecastCards(null);
            drawForecastChart(null, daily);
            $('#fcMeta').textContent = 'Prediksi dihitung otomatis begitu data harian nyata mencukupi. Data prediksi tidak pernah digabungkan ke histori observasi.';
            return;
        }

        if (!force && sig === fcSig && lastForecast && lastForecast.ok) {
            if (btnRetrain) btnRetrain.disabled = false;
            $('#fcProgressWrap').hidden = true;
            setBadge($('#fcBadge'), 'Siap', 'ok');
            renderForecastCards(lastForecast.forecast);
            drawForecastChart(lastForecast, daily);
            return;
        }

        // Never launch a second LSTM training while one is already in flight: each
        // pass is a full 160-epoch in-browser training. Re-navigation used to start
        // a duplicate run because `lastForecast` is only assigned after `await`.
        if (fcTraining) {
            if (btnRetrain) btnRetrain.disabled = true;
            return;
        }

        const token = ++fcToken;
        fcSig = sig;
        if (btnRetrain) btnRetrain.disabled = true;
        setBadge($('#fcBadge'), 'Melatih model…', 'warn');
        setProgress(FC.MIN_DAYS, 'Melatih LSTM di browser dari histori nyata, tunggu beberapa detik…');
        $('#fcProgressWrap').hidden = false;
        renderForecastCards(null);
        drawForecastChart(null, daily);

        fcTraining = true;
        try {
            const res = await FC.run(daily);
            if (token !== fcToken) return;
            if (!res || !res.ok) {
                throw new Error((res && res.error) ? res.error : 'Pelatihan LSTM tidak menghasilkan prediksi');
            }
            lastForecast = res;
            if (btnRetrain) btnRetrain.disabled = false;
            $('#fcProgressWrap').hidden = true;
            setBadge($('#fcBadge'), 'Siap', 'ok');
            renderForecastCards(res.forecast);
            drawForecastChart(res, daily);
            $('#fcMeta').textContent =
                `Dilatih dari ${res.history.length} hari observasi nyata (${res.samples} sampel, tanpa interpolasi sintetis) · galat latih MSE ${res.loss.toFixed(4)} · ` +
                (res.useStage ? 'masukan: lebar daun + tahap CNN.' : 'masukan: lebar daun (kelas CNN belum lengkap).');
        } catch (err) {
            if (token !== fcToken) return;
            fcSig = '';
            lastForecast = null;
            if (btnRetrain) btnRetrain.disabled = GS.daily().length < FC.MIN_DAYS;
            setBadge($('#fcBadge'), 'Gagal', 'err');
            $('#fcProgressWrap').hidden = true;
            $('#fcMeta').textContent = 'Prediksi gagal: ' + (err && err.message ? err.message : 'kesalahan tidak diketahui');
        } finally {
            fcTraining = false;
        }
    }

    function bindForecast() {
        const btn = $('#fcRetrain');
        if (btn) {
            btn.addEventListener('click', () => {
                if (GS.daily().length >= FC.MIN_DAYS) renderForecast(true);
            });
        }
    }

    // AI Assistant
    function aiContext() {
        const leaf = GS.latest();
        return { sensor: DS.getLatest(), leaf: leaf, forecast: lastForecast };
    }

    async function aiAsk(text) {
        const q = String(text || '').trim();
        if (!q) return;
        // Pastikan prediksi sudah dihitung bila ditanyakan dan datanya cukup.
        if (/prediksi|lstm|ramal|besok/i.test(q) && !lastForecast && GS.daily().length >= FC.MIN_DAYS) {
            await renderForecast(false);
        }
        await AI.query(q, aiContext());
        AI.render($('#aiThread'));
    }

    function bindAI() {
        AI.render($('#aiThread'));
        $('#aiChips').addEventListener('click', e => {
            const b = e.target.closest('.chip');
            if (b) aiAsk(b.dataset.q);
        });
        $('#aiDiag').addEventListener('click', () => aiAsk('Analisis kondisi real-time'));
        $('#aiForm').addEventListener('submit', e => {
            e.preventDefault();
            const input = $('#aiInput');
            const v = input.value;
            input.value = '';
            aiAsk(v);
        });
    }

    // Navigasi
    function renderPage(id) {
        if (id === 'dashboard') renderDashboard();
        else if (id === 'kamera') renderCamera();
        else if (id === 'prediksi') renderForecast(false);
        else if (id === 'history') renderHistory();
        else if (id === 'ai') AI.render($('#aiThread'));
    }

    function showPage(id) {
        if (!PAGES[id]) id = 'dashboard';
        if (activePage === 'kamera' && id !== 'kamera') {
            if (cam.running || cam.connectTimer || ($('#camImg') && $('#camImg').getAttribute('src'))) {
                camStop();
            }
        }
        activePage = id;
        Object.keys(PAGES).forEach(k => { $('#p-' + k).hidden = k !== id; });
        $$('.nav-link').forEach(a => {
            const on = a.dataset.page === id;
            a.classList.toggle('active', on);
            if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
        });
        $('#ptitle').textContent = PAGES[id].title;
        $('#psub').textContent = PAGES[id].sub;
        document.title = PAGES[id].title + ' · Selada Keriting Monitor';
        renderPage(id);
        window.scrollTo(0, 0);
    }

    function route() {
        showPage((location.hash || '#dashboard').replace(/^#/, ''));
    }

    // Inisialisasi
    function init() {
        updateClock();
        if (!clockTimer) {
            clockTimer = setInterval(updateClock, 1000);
            if (clockTimer && typeof clockTimer.unref === 'function') clockTimer.unref();
        }
        bindDashboard();
        bindHistory();
        bindCamera();
        bindForecast();
        bindAI();

        DS.onChange(() => {
            if (activePage === 'dashboard') { renderKPIs(); renderTeleCharts(); }
            else if (activePage === 'history') { renderHistory(); }
        });
        GS.onChange(() => {
            if (activePage === 'dashboard') { renderKPIs(); renderLeafChart(); }
            else if (activePage === 'kamera') renderCamera();
            else if (activePage === 'prediksi') renderForecast(false);
        });

        let resizeTimer = null;
        const lastWidths = new WeakMap();
        const rerender = (entries) => {
            if (Array.isArray(entries)) {
                let changed = false;
                entries.forEach(ent => {
                    const w = Math.round(ent.contentRect ? ent.contentRect.width : 0);
                    if (w > 0 && lastWidths.get(ent.target) !== w) {
                        lastWidths.set(ent.target, w);
                        changed = true;
                    }
                });
                if (!changed) return;
            }
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (activePage === 'dashboard') { renderTeleCharts(); renderLeafChart(); }
                else if (activePage === 'prediksi' && lastForecast) drawForecastChart(lastForecast, GS.daily());
                else if (activePage === 'prediksi') drawForecastChart(null, GS.daily());
            }, 150);
        };
        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(rerender);
            ['#chSoil', '#chTemp', '#chAir', '#chLeaf', '#chForecast'].forEach(s => {
                const el = $(s);
                if (el) ro.observe(el);
            });
        } else {
            window.addEventListener('resize', rerender);
        }
        window.addEventListener('hashchange', route);

        route();
        FB.subscribeStatus(onConnStatus);
        FB.start();
        GS.start();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
