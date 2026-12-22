'use strict';

/* ============================================================
   TRADING YANG 7 PRO — WEB PWA
   Работает без Python-бэкенда:
   Binance / ExchangeRate — напрямую (CORS открыт),
   MOEX / RSS — через CORS-прокси с fallback на синтетику.
============================================================ */

const BINANCE = 'https://api.binance.com';
const ALLORIGINS = 'https://api.allorigins.win/raw?url=';

const CRYPTO = {
    BTCUSDT: 'Bitcoin',
    ETHUSDT: 'Ethereum',
    BNBUSDT: 'BNB',
    SOLUSDT: 'Solana',
    XRPUSDT: 'XRP',
    TONUSDT: 'Toncoin',
    DOGEUSDT: 'Dogecoin',
    ADAUSDT: 'Cardano',
    TRXUSDT: 'TRON',
    AVAXUSDT: 'Avalanche',
    LINKUSDT: 'Chainlink',
    DOTUSDT: 'Polkadot'
};

const MOEX = {
    SBER: 'Сбербанк',
    GAZP: 'Газпром',
    LKOH: 'ЛУКОЙЛ',
    YDEX: 'Яндекс',
    GMKN: 'Норникель',
    ROSN: 'Роснефть',
    VTBR: 'ВТБ'
};

const INTERVAL_SECONDS = {
    '1m': 60,
    '5m': 300,
    '15m': 900,
    '30m': 1800,
    '1h': 3600,
    '4h': 14400,
    '1d': 86400,
    '1w': 604800,
    '1M': 2592000
};

const BASE_PRICES = {
    BTCUSDT: 68000, ETHUSDT: 3400, BNBUSDT: 580, SOLUSDT: 170,
    XRPUSDT: 0.62, TONUSDT: 5.8, DOGEUSDT: 0.15, ADAUSDT: 0.45,
    TRXUSDT: 0.12, AVAXUSDT: 32, LINKUSDT: 15, DOTUSDT: 7,
    SBER: 280, GAZP: 145, LKOH: 7100, YDEX: 4200, GMKN: 150,
    ROSN: 560, VTBR: 0.024
};

let lastAnalysis = null;
let lastScan = null;
let trainingChartData = null;
let voices = [];
let deferredInstallPrompt = null;

const chartState = {
    count: 80,
    start: null,
    dragging: false,
    dragStartX: 0,
    dragStartStart: 0,
    pointers: new Map(),
    pinchStartDist: 0,
    pinchStartCount: 0,
    crosshair: null,
    lastRender: null
};

/* ============================================================
   UTILS
============================================================ */

const $ = (id) => document.getElementById(id);

function escapeHTML(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function flashMessage(text) {
    let el = $('tyToast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'tyToast';
        el.style.position = 'fixed';
        el.style.left = '50%';
        el.style.bottom = '28px';
        el.style.transform = 'translateX(-50%)';
        el.style.background = '#1d1d1d';
        el.style.color = '#f2f2f2';
        el.style.border = '1px solid #555';
        el.style.borderRadius = '9px';
        el.style.padding = '10px 16px';
        el.style.fontSize = '13px';
        el.style.zIndex = '10000';
        el.style.opacity = '0';
        el.style.transition = 'opacity .2s ease';
        el.style.pointerEvents = 'none';
        el.style.maxWidth = '85vw';
        el.style.textAlign = 'center';
        document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(el._timer);
    el._timer = setTimeout(() => { el.style.opacity = '0'; }, 2200);
}

function formatPrice(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n);
    if (abs >= 1000) return n.toFixed(2);
    if (abs >= 100) return n.toFixed(2);
    if (abs >= 1) return n.toFixed(4);
    return n.toFixed(6);
}

function formatMoney(value) {
    return '$' + Number(value).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function formatTime(ts) {
    if (!ts) return '';
    const d = new Date(ts * 1000);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    return dd + '.' + mo + ' ' + hh + ':' + mm;
}

function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
}

function assetName(symbol) {
    return CRYPTO[symbol] || MOEX[symbol] || symbol;
}

function iconFor(symbol) {
    const map = {
        BTCUSDT: '₿', ETHUSDT: 'Ξ', BNBUSDT: 'B', SOLUSDT: 'S',
        XRPUSDT: 'X', TONUSDT: 'T', DOGEUSDT: 'Ð', ADAUSDT: 'A',
        TRXUSDT: 'T', AVAXUSDT: 'A', LINKUSDT: 'L', DOTUSDT: 'D'
    };
    return map[symbol] || '₽';
}

/* ============================================================
   FETCH
============================================================ */

async function fetchText(url, timeout = 10000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.text();
    } finally {
        clearTimeout(timer);
    }
}

async function fetchJson(url, timeout = 10000) {
    return JSON.parse(await fetchText(url, timeout));
}

async function fetchBinanceKlines(symbol, interval, limit = 260) {
    const url = `${BINANCE}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
    const rows = await fetchJson(url, 12000);
    const candles = [];
    for (const row of rows) {
        candles.push({
            time: Math.floor(Number(row[0]) / 1000),
            open: Number(row[1]),
            high: Number(row[2]),
            low: Number(row[3]),
            close: Number(row[4]),
            volume: Number(row[5])
        });
    }
    return candles;
}

async function fetchBinancePrice(symbol) {
    const url = `${BINANCE}/api/v3/ticker/price?symbol=${encodeURIComponent(symbol)}`;
    const data = await fetchJson(url, 10000);
    return Number(data.price);
}

async function fetchMoexKlines(symbol, interval, limit = 260) {
    const intervalMap = { '5m': 1, '15m': 10, '1h': 60, '4h': 60, '1d': 24 };
    const moexInterval = intervalMap[interval] || 10;
    const params = new URLSearchParams({
        'iss.meta': 'off',
        'iss.only': 'candles',
        'candles.columns': 'begin,open,high,low,close,volume',
        'interval': String(moexInterval),
        'start': '0'
    });
    const url = `https://iss.moex.com/iss/engines/stock/markets/shares/securities/${encodeURIComponent(symbol)}/candles.json?${params}`;
    const raw = await fetchText(ALLORIGINS + encodeURIComponent(url), 10000);
    const data = JSON.parse(raw);
    const rows = (data.candles && data.candles.data) || [];
    const result = [];
    for (const row of rows) {
        try {
            const t = new Date(row[0]).getTime() / 1000;
            result.push({
                time: Math.floor(t),
                open: Number(row[1]),
                high: Number(row[2]),
                low: Number(row[3]),
                close: Number(row[4]),
                volume: Number(row[5] || 0)
            });
        } catch (e) {}
    }
    if (result.length < 20) throw new Error('MOEX: мало свечей');
    return result.slice(-limit);
}

async function fetchMoexPrice(symbol) {
    const url = `https://iss.moex.com/iss/engines/stock/markets/shares/securities/${encodeURIComponent(symbol)}.json?iss.meta=off&iss.only=marketdata&marketdata.columns=SECID,LAST,LCURRENTPRICE`;
    const raw = await fetchText(ALLORIGINS + encodeURIComponent(url), 10000);
    const data = JSON.parse(raw);
    const rows = (data.marketdata && data.marketdata.data) || [];
    if (!rows.length) throw new Error('MOEX: нет котировки');
    const row = rows[0];
    const price = row[1] != null ? row[1] : row[2];
    if (price == null) throw new Error('MOEX: цена недоступна');
    return Number(price);
}

function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function generateSyntheticCandles(symbol, interval, limit = 240) {
    let state = hashString(symbol + ':' + interval) || 123456789;
    function rnd() {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    }

    const base = BASE_PRICES[symbol] || 100;
    const step = INTERVAL_SECONDS[interval] || 900;
    const now = Math.floor(Date.now() / 1000);
    const start = now - step * limit;

    const volatility = CRYPTO[symbol] ? 0.008 : 0.004;
    const phase = rnd() * Math.PI * 2;
    const drift = (rnd() - 0.42) * volatility * 0.6;

    let price = base * (0.92 + rnd() * 0.16);
    const candles = [];

    for (let i = 0; i < limit; i++) {
        const trend = Math.sin(i * 0.06 + phase) * volatility * 0.9;
        const noise = (rnd() - 0.5) * volatility * 1.6;

        const open = price;
        const close = Math.max(base * 0.15, open * (1 + drift + trend + noise));
        const high = Math.max(open, close) * (1 + rnd() * volatility * 0.7);
        const low = Math.min(open, close) * (1 - rnd() * volatility * 0.7);
        const volume = (0.5 + rnd() * 1.8) * (CRYPTO[symbol] ? 1000 : 50000);

        candles.push({
            time: start + i * step,
            open: +open.toFixed(6),
            high: +high.toFixed(6),
            low: +low.toFixed(6),
            close: +close.toFixed(6),
            volume: +volume.toFixed(2)
        });

        price = close;
    }

    return candles;
}

async function fetchCandles(symbol, interval, limit = 260) {
    if (CRYPTO[symbol]) {
        try {
            const rows = await fetchBinanceKlines(symbol, interval, limit);
            if (rows.length >= 20) return { candles: rows, source: 'Binance' };
        } catch (e) {
            console.warn('Binance fallback', symbol, e);
        }
    }

    if (MOEX[symbol]) {
        try {
            const rows = await fetchMoexKlines(symbol, interval, limit);
            if (rows.length >= 20) return { candles: rows, source: 'MOEX ISS' };
        } catch (e) {
            console.warn('MOEX fallback', symbol, e);
        }
    }

    return {
        candles: generateSyntheticCandles(symbol, interval, limit),
        source: 'Simulated'
    };
}

async function fetchPrice(symbol) {
    if (CRYPTO[symbol]) {
        try {
            return { price: await fetchBinancePrice(symbol), source: 'Binance' };
        } catch (e) {}
    }

    if (MOEX[symbol]) {
        try {
            return { price: await fetchMoexPrice(symbol), source: 'MOEX ISS' };
        } catch (e) {}
    }

    const { candles, source } = await fetchCandles(symbol, '15m', 30);
    return {
        price: candles[candles.length - 1].close,
        source
    };
}

/* ============================================================
   INDICATORS
============================================================ */

function calcEMA(values, period) {
    if (!values.length) return [];
    const k = 2 / (period + 1);
    const out = [values[0]];
    for (let i = 1; i < values.length; i++) {
        out.push(values[i] * k + out[i - 1] * (1 - k));
    }
    return out;
}

function calcRSI(closes, period = 14) {
    if (closes.length < period + 1) return 50;
    const gains = [];
    const losses = [];

    for (let i = 1; i < closes.length; i++) {
        const diff = closes[i] - closes[i - 1];
        gains.push(Math.max(diff, 0));
        losses.push(Math.max(-diff, 0));
    }

    let avgGain = gains.slice(0, period).reduce((a, b) => a + b, 0) / period;
    let avgLoss = losses.slice(0, period).reduce((a, b) => a + b, 0) / period;

    for (let i = period; i < gains.length; i++) {
        avgGain = (avgGain * (period - 1) + gains[i]) / period;
        avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
    }

    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - (100 / (1 + rs));
}

function calcMACD(closes) {
    const ema12 = calcEMA(closes, 12);
    const ema26 = calcEMA(closes, 26);
    const macd = [];
    for (let i = 0; i < closes.length; i++) {
        macd.push((ema12[i] || 0) - (ema26[i] || 0));
    }
    const signal = calcEMA(macd, 9);
    const histogram = [];
    for (let i = 0; i < closes.length; i++) {
        histogram.push((macd[i] || 0) - (signal[i] || 0));
    }
    return { macd, signal, histogram };
}

function calcATR(candles, period = 14) {
    if (candles.length < 2) return 0;
    const trs = [];
    for (let i = 1; i < candles.length; i++) {
        const h = candles[i].high;
        const l = candles[i].low;
        const pc = candles[i - 1].close;
        trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }
    const window = trs.slice(-period);
    return window.reduce((a, b) => a + b, 0) / window.length;
}

function linearSlope(values) {
    const n = values.length;
    if (n < 2) return 0;
    const xMean = (n - 1) / 2;
    const yMean = values.reduce((a, b) => a + b, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
        const dx = i - xMean;
        num += dx * (values[i] - yMean);
        den += dx * dx;
    }
    return den ? num / den : 0;
}

/* ============================================================
   ANALYSIS
============================================================ */

async function analyzeMarket(symbol, interval) {
    const result = await fetchCandles(symbol, interval, 260);
    const candles = result.candles;
    const source = result.source;

    if (candles.length < 25) throw new Error('Недостаточно свечей');

    const closes = candles.map(c => c.close);
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    const volumes = candles.map(c => c.volume);

    const lastPrice = closes[closes.length - 1];

    const ema9 = calcEMA(closes, 9);
    const ema21 = calcEMA(closes, 21);
    const ema50 = calcEMA(closes, 50);

    const e9 = ema9[ema9.length - 1];
    const e21 = ema21[ema21.length - 1];
    const e50 = ema50[ema50.length - 1];

    const rsi = calcRSI(closes, 14);
    const macdData = calcMACD(closes);
    const macdVal = macdData.macd[macdData.macd.length - 1];
    const signalVal = macdData.signal[macdData.signal.length - 1];
    const histVal = macdData.histogram[macdData.histogram.length - 1];

    const atr = calcATR(candles, 14);
    const support = Math.min(...lows.slice(-40));
    const resistance = Math.max(...highs.slice(-40));

    const recent = closes.slice(-20);
    const slope = linearSlope(recent);
    const slopePct = lastPrice ? (slope / lastPrice) * 100 : 0;

    let score = 0;
    const reasons = [];

    if (e9 > e21) {
        score += 25;
        reasons.push('EMA 9 выше EMA 21 — краткосрочный импульс вверх.');
    } else {
        score -= 25;
        reasons.push('EMA 9 ниже EMA 21 — краткосрочный импульс вниз.');
    }

    if (closes.length >= 50) {
        if (e21 > e50) {
            score += 20;
            reasons.push('EMA 21 выше EMA 50 — средний тренд бычий.');
        } else {
            score -= 20;
            reasons.push('EMA 21 ниже EMA 50 — средний тренд медвежий.');
        }
    }

    if (lastPrice > e21) {
        score += 15;
        reasons.push('Цена держится выше EMA 21.');
    } else {
        score -= 15;
        reasons.push('Цена торгуется ниже EMA 21.');
    }

    if (rsi >= 70) {
        score -= 10;
        reasons.push('RSI ' + rsi.toFixed(1) + ' — перекупленность, риск отката.');
    } else if (rsi <= 30) {
        score += 10;
        reasons.push('RSI ' + rsi.toFixed(1) + ' — перепроданность, возможен отскок.');
    } else if (rsi > 55) {
        score += 12;
        reasons.push('RSI ' + rsi.toFixed(1) + ' — покупатели контролируют рынок.');
    } else if (rsi < 45) {
        score -= 12;
        reasons.push('RSI ' + rsi.toFixed(1) + ' — продавцы сильнее.');
    } else {
        reasons.push('RSI ' + rsi.toFixed(1) + ' — нейтральная зона.');
    }

    if (histVal > 0) {
        score += 18;
        reasons.push('Гистограмма MACD положительная.');
    } else {
        score -= 18;
        reasons.push('Гистограмма MACD отрицательная.');
    }

    if (slopePct > 0.08) {
        score += 15;
        reasons.push('Наклон последних свечей восходящий.');
    } else if (slopePct < -0.08) {
        score -= 15;
        reasons.push('Наклон последних свечей нисходящий.');
    }

    score = clamp(score, -100, 100);

    let direction = 'NEUTRAL';
    let directionRu = 'БОКОВИК / НЕОПРЕДЕЛЁННОСТЬ';

    if (score >= 18) {
        direction = 'BULLISH';
        directionRu = 'БЫЧИЙ ТРЕНД';
    } else if (score <= -18) {
        direction = 'BEARISH';
        directionRu = 'МЕДВЕЖИЙ ТРЕНД';
    }

    const confidence = clamp(45 + Math.abs(score) * 0.55, 35, 96);

    const horizon = 12;
    const forecast = [];

    let baseDrift = slope * 0.85;
    if (direction === 'BULLISH') {
        baseDrift = Math.max(baseDrift, atr * 0.16 * (Math.abs(score) / 60));
    } else if (direction === 'BEARISH') {
        baseDrift = Math.min(baseDrift, -atr * 0.16 * (Math.abs(score) / 60));
    }

    const stepTs = INTERVAL_SECONDS[interval] || 900;
    const lastTs = candles[candles.length - 1].time;
    let current = lastPrice;

    for (let i = 1; i <= horizon; i++) {
        const damp = Math.pow(0.90, i * 0.25);
        const wave = Math.sin(i * 0.9) * atr * 0.08;
        current += baseDrift * damp + wave;

        const cone = atr * 0.7 * Math.sqrt(i);
        forecast.push({
            step: i,
            time: lastTs + stepTs * i,
            price: +current.toFixed(6),
            low: +(current - cone).toFixed(6),
            high: +(current + cone).toFixed(6)
        });
    }

    const targetPrice = forecast[forecast.length - 1].price;
    const expectedChangePct = lastPrice ? ((targetPrice - lastPrice) / lastPrice) * 100 : 0;
    const firstClose = closes[0];
    const changePercent = firstClose ? ((lastPrice - firstClose) / firstClose) * 100 : 0;

    const summary =
        assetName(symbol) + ' (' + symbol + '), интервал ' + interval + '. ' +
        'Текущая цена ' + lastPrice.toFixed(4) + '. ' +
        'Сигнал: ' + directionRu + ', уверенность ' + confidence.toFixed(0) + '%. ' +
        'Цель на ' + horizon + ' свечей: ' + targetPrice.toFixed(4) + ' (' +
        (expectedChangePct >= 0 ? '+' : '') + expectedChangePct.toFixed(2) + '%).';

    return {
        symbol,
        name: assetName(symbol),
        interval,
        source,
        price: +lastPrice.toFixed(6),
        change_percent: +changePercent.toFixed(2),
        direction,
        direction_ru: directionRu,
        score: +score.toFixed(1),
        confidence: +confidence.toFixed(1),
        horizon,
        target_price: +targetPrice.toFixed(6),
        expected_change_pct: +expectedChangePct.toFixed(2),
        support: +support.toFixed(6),
        resistance: +resistance.toFixed(6),
        atr: +atr.toFixed(6),
        indicators: {
            ema9: +e9.toFixed(6),
            ema21: +e21.toFixed(6),
            ema50: +e50.toFixed(6),
            rsi: +rsi.toFixed(2),
            macd: +macdVal.toFixed(6),
            macd_signal: +signalVal.toFixed(6),
            macd_hist: +histVal.toFixed(6)
        },
        reasons,
        forecast,
        candles: candles.slice(-160),
        updated_at: new Date().toISOString()
    };
}

/* ============================================================
   NAVIGATION
============================================================ */

function showPage(pageName) {
    const pages = document.querySelectorAll('.page');
    const target = $(pageName);
    if (!target) return;

    pages.forEach(p => p.classList.remove('active'));
    target.classList.add('active');

    const sidebar = $('sidebar');
    if (sidebar) sidebar.classList.remove('open');

    if (pageName === 'market') {
        loadMarketPrices();
        loadUsdRub();
    }

    if (pageName === 'news') loadNews();

    if (pageName === 'learning') applyLearningProgress();

    if (pageName === 'voice') {
        loadVoices();
        setupVoiceControls();
    }

    if (pageName === 'scanner' && lastScan) renderScanner(lastScan);

    if (pageName === 'analysis') {
        setTimeout(() => drawChart(lastAnalysis), 60);
    }

    if (pageName === 'training') {
        setTimeout(() => {
            if (trainingChartData) drawTrainingChart(trainingChartData);
            else loadTrainingChart();
        }, 100);
    }

    if (pageName === 'home') updateDashboard();
    if (pageName === 'profile') updateDashboard();
}

function setupMenu() {
    const menuButton = $('menuButton');
    const sidebar = $('sidebar');
    if (menuButton && sidebar) {
        menuButton.addEventListener('click', () => sidebar.classList.toggle('open'));
    }
}

function setupTheme() {
    const themeButton = $('themeButton');
    const saved = localStorage.getItem('ty_theme');
    if (saved === 'light') document.body.classList.add('light-theme');

    if (themeButton) {
        themeButton.addEventListener('click', () => {
            document.body.classList.toggle('light-theme');
            const isLight = document.body.classList.contains('light-theme');
            localStorage.setItem('ty_theme', isLight ? 'light' : 'dark');

            if (lastAnalysis) setTimeout(() => drawChart(lastAnalysis), 60);
            if (trainingChartData) setTimeout(() => drawTrainingChart(trainingChartData), 60);
        });
    }
}

/* ============================================================
   SYMBOLS / LIBRARY
============================================================ */

function setupSymbols() {
    const select = $('analysisSymbol');
    if (!select) return;

    select.innerHTML = '';

    const cryptoGroup = document.createElement('optgroup');
    cryptoGroup.label = 'Криптовалюты';

    Object.keys(CRYPTO).forEach(symbol => {
        const opt = document.createElement('option');
        opt.value = symbol;
        opt.textContent = CRYPTO[symbol] + ' (' + symbol + ')';
        cryptoGroup.appendChild(opt);
    });

    const moexGroup = document.createElement('optgroup');
    moexGroup.label = 'Акции MOEX';

    Object.keys(MOEX).forEach(symbol => {
        const opt = document.createElement('option');
        opt.value = symbol;
        opt.textContent = MOEX[symbol] + ' (' + symbol + ')';
        moexGroup.appendChild(opt);
    });

    select.appendChild(cryptoGroup);
    select.appendChild(moexGroup);
    select.value = 'BTCUSDT';
}

function buildLibrary() {
    const cryptoBox = $('cryptoLibrary');
    const moexBox = $('moexLibrary');

    if (cryptoBox) {
        cryptoBox.innerHTML = Object.keys(CRYPTO).map(symbol => `
            <div class="asset-row">
                <div class="asset-icon">${iconFor(symbol)}</div>
                <div class="asset-info">
                    <strong>${escapeHTML(CRYPTO[symbol])}</strong>
                    <small>${symbol}</small>
                </div>
                <button class="mini-btn" onclick="quickAnalyze('${symbol}')">Анализ</button>
            </div>
        `).join('');
    }

    if (moexBox) {
        moexBox.innerHTML = Object.keys(MOEX).map(symbol => `
            <div class="asset-row">
                <div class="asset-icon">₽</div>
                <div class="asset-info">
                    <strong>${escapeHTML(MOEX[symbol])}</strong>
                    <small>${symbol}</small>
                </div>
                <button class="mini-btn" onclick="quickAnalyze('${symbol}')">Анализ</button>
            </div>
        `).join('');
    }
}

/* ============================================================
   CHART
============================================================ */

function resetChartView() {
    chartState.count = 80;
    chartState.start = null;
    chartState.crosshair = null;
}

function setChartZoom(newCount) {
    const lr = chartState.lastRender;
    if (!lr) return;
    chartState.count = clamp(Math.round(newCount), 16, lr.totalSlots);
    chartState.start = clamp(
        chartState.start ?? (lr.totalSlots - chartState.count),
        0,
        Math.max(0, lr.totalSlots - chartState.count)
    );
    if (lastAnalysis) drawChart(lastAnalysis);
}

function drawChart(data) {
    const canvas = $('chartCanvas');
    if (!canvas) return;

    const page = $('analysis');
    if (page && !page.classList.contains('active')) return;

    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) {
        setTimeout(() => drawChart(data), 100);
        return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const w = rect.width;
    const h = rect.height;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0b0b0b';
    ctx.fillRect(0, 0, w, h);

    if (!data || !Array.isArray(data.candles) || data.candles.length < 2) {
        ctx.fillStyle = '#929292';
        ctx.font = '13px Arial';
        ctx.textAlign = 'center';
        ctx.fillText('Запусти анализ — здесь появится график', w / 2, h / 2);
        ctx.textAlign = 'left';
        chartState.lastRender = null;
        return;
    }

    const candles = data.candles;
    const forecast = Array.isArray(data.forecast) ? data.forecast : [];
    const closes = candles.map(c => c.close);

    const ema9 = calcEMA(closes, 9);
    const ema21 = calcEMA(closes, 21);

    const totalSlots = candles.length + forecast.length;
    const count = clamp(Math.round(chartState.count), 16, totalSlots);

    let start = chartState.start;
    if (start == null) start = Math.max(0, totalSlots - count);
    start = clamp(Math.round(start), 0, Math.max(0, totalSlots - count));

    chartState.count = count;
    chartState.start = start;

    const end = start + count;

    const left = 10;
    const right = 64;
    const top = 16;
    const bottom = 28;
    const plotW = w - left - right;
    const plotH = h - top - bottom;

    if (plotW < 40 || plotH < 40) return;

    const xFor = (i) => {
        if (count <= 1) return left;
        return left + ((i - start) / (count - 1)) * plotW;
    };

    let minPrice = Infinity;
    let maxPrice = -Infinity;

    for (let i = Math.max(0, start); i < Math.min(candles.length, end); i++) {
        const c = candles[i];
        minPrice = Math.min(minPrice, c.low);
        maxPrice = Math.max(maxPrice, c.high);
    }

    for (let i = Math.max(0, start - candles.length); i < Math.min(forecast.length, end - candles.length); i++) {
        const f = forecast[i];
        minPrice = Math.min(minPrice, f.low);
        maxPrice = Math.max(maxPrice, f.high);
    }

    if (!Number.isFinite(minPrice) || !Number.isFinite(maxPrice)) {
        minPrice = Math.min(...closes);
        maxPrice = Math.max(...closes);
    }

    const pad = (maxPrice - minPrice) * 0.08 || Math.abs(maxPrice) * 0.02 || 1;
    minPrice -= pad;
    maxPrice += pad;

    const yFor = (price) => {
        const ratio = (price - minPrice) / (maxPrice - minPrice || 1);
        return top + (1 - ratio) * plotH;
    };

    const priceForY = (y) => {
        const ratio = 1 - ((y - top) / plotH);
        return minPrice + ratio * (maxPrice - minPrice);
    };

    ctx.font = '10px Arial';
    ctx.textBaseline = 'middle';

    for (let i = 0; i <= 5; i++) {
        const y = top + (plotH / 5) * i;
        ctx.strokeStyle = 'rgba(255,255,255,0.07)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 5]);
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(w - right, y);
        ctx.stroke();
        ctx.setLineDash([]);

        const p = priceForY(y);
        ctx.fillStyle = '#8a8a8a';
        ctx.textAlign = 'left';
        ctx.fillText(formatPrice(p), w - right + 6, y);
    }

    const ticks = Math.min(6, Math.max(3, Math.floor(plotW / 90)));

    for (let i = 0; i <= ticks; i++) {
        const slot = start + Math.round((count - 1) * (i / ticks));
        if (slot < 0 || slot >= totalSlots) continue;
        const x = xFor(slot);
        ctx.strokeStyle = 'rgba(255,255,255,0.05)';
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, h - bottom);
        ctx.stroke();
    }

    if (Number.isFinite(data.support) && data.support > minPrice && data.support < maxPrice) {
        const y = yFor(data.support);
        ctx.strokeStyle = 'rgba(168,214,178,0.35)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(w - right, y);
        ctx.stroke();
        ctx.setLineDash([]);
    }

    if (Number.isFinite(data.resistance) && data.resistance > minPrice && data.resistance < maxPrice) {
        const y = yFor(data.resistance);
        ctx.strokeStyle = 'rgba(217,155,155,0.35)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(w - right, y);
        ctx.stroke();
        ctx.setLineDash([]);
    }

    const sepIndex = candles.length - 1;
    if (forecast.length > 0 && sepIndex >= start && sepIndex <= end) {
        const sepX = xFor(sepIndex);
        ctx.strokeStyle = 'rgba(255,255,255,0.18)';
        ctx.setLineDash([3, 5]);
        ctx.beginPath();
        ctx.moveTo(sepX, top);
        ctx.lineTo(sepX, h - bottom);
        ctx.stroke();
        ctx.setLineDash([]);
    }

    const coneColor = data.direction === 'BULLISH'
        ? 'rgba(111,191,139,0.16)'
        : data.direction === 'BEARISH'
            ? 'rgba(201,107,107,0.16)'
            : 'rgba(150,150,150,0.13)';

    if (forecast.length > 0) {
        const fStart = Math.max(0, start - candles.length);
        const fEnd = Math.min(forecast.length, end - candles.length);

        if (fEnd > fStart) {
            const lastCandle = candles[candles.length - 1];
            const lastSlot = candles.length - 1;
            const upper = [];
            const lower = [];

            for (let i = fStart; i < fEnd; i++) {
                const f = forecast[i];
                const slot = candles.length + i;
                upper.push({ x: xFor(slot), y: yFor(f.high) });
                lower.push({ x: xFor(slot), y: yFor(f.low) });
            }

            ctx.beginPath();

            if (lastSlot >= start) {
                ctx.moveTo(xFor(lastSlot), yFor(lastCandle.close));
            } else {
                ctx.moveTo(upper[0].x, upper[0].y);
            }

            for (const p of upper) ctx.lineTo(p.x, p.y);
            for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i].x, lower[i].y);

            ctx.closePath();
            ctx.fillStyle = coneColor;
            ctx.fill();
        }
    }

    const slotW = plotW / Math.max(1, count);
    const bodyW = Math.max(1.5, Math.min(11, slotW * 0.62));

    for (let i = Math.max(0, start); i < Math.min(candles.length, end); i++) {
        const c = candles[i];
        const x = xFor(i);
        const yHigh = yFor(c.high);
        const yLow = yFor(c.low);
        const yOpen = yFor(c.open);
        const yClose = yFor(c.close);
        const up = c.close >= c.open;

        ctx.strokeStyle = up ? '#5fb37f' : '#c95f5f';
        ctx.fillStyle = up ? '#5fb37f' : '#c95f5f';
        ctx.lineWidth = 1;

        ctx.beginPath();
        ctx.moveTo(x, yHigh);
        ctx.lineTo(x, yLow);
        ctx.stroke();

        const bodyTop = Math.min(yOpen, yClose);
        const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
        ctx.fillRect(x - bodyW / 2, bodyTop, bodyW, bodyH);
    }

    for (const [arr, color] of [[ema9, '#5b9bd5'], [ema21, '#2f7fbf']]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        let started = false;

        for (let i = Math.max(0, start); i < Math.min(candles.length, end); i++) {
            const x = xFor(i);
            const y = yFor(arr[i]);
            if (!started) {
                ctx.moveTo(x, y);
                started = true;
            } else {
                ctx.lineTo(x, y);
            }
        }
        ctx.stroke();
    }

    if (forecast.length > 0) {
        const fStart = Math.max(0, start - candles.length);
        const fEnd = Math.min(forecast.length, end - candles.length);

        if (fEnd > fStart) {
            const color = data.direction === 'BULLISH'
                ? '#a8d6b2'
                : data.direction === 'BEARISH'
                    ? '#d99b9b'
                    : '#d6c48a';

            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            ctx.setLineDash([6, 4]);
            ctx.beginPath();
            let started = false;

            if (candles.length - 1 >= start && candles.length - 1 < end) {
                ctx.moveTo(xFor(candles.length - 1), yFor(candles[candles.length - 1].close));
                started = true;
            }

            for (let i = fStart; i < fEnd; i++) {
                const slot = candles.length + i;
                const x = xFor(slot);
                const y = yFor(forecast[i].price);

                if (!started) {
                    ctx.moveTo(x, y);
                    started = true;
                } else {
                    ctx.lineTo(x, y);
                }
            }

            ctx.stroke();
            ctx.setLineDash([]);

            const lastF = forecast[fEnd - 1];
            const lastSlot = candles.length + fEnd - 1;
            const tx = xFor(lastSlot);
            const ty = yFor(lastF.price);
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(tx, ty, 3.2, 0, Math.PI * 2);
            ctx.fill();
        }
    }

    const lastCandle = candles[candles.length - 1];
    const lastPrice = lastCandle.close;
    const lastPriceY = yFor(lastPrice);

    ctx.strokeStyle = 'rgba(217,83,79,0.8)';
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(left, lastPriceY);
    ctx.lineTo(w - right, lastPriceY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#d9534f';
    ctx.fillRect(w - right + 2, lastPriceY - 9, right - 4, 18);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.font = '10px Arial';
    ctx.fillText(formatPrice(lastPrice), w - right + 6, lastPriceY + 1);

    ctx.fillStyle = '#7d7d7d';
    ctx.textAlign = 'center';
    ctx.font = '10px Arial';

    for (let i = 0; i <= ticks; i++) {
        const slot = start + Math.round((count - 1) * (i / ticks));
        if (slot < 0 || slot >= totalSlots) continue;

        let ts = null;
        if (slot < candles.length) ts = candles[slot].time;
        else ts = forecast[slot - candles.length] ? forecast[slot - candles.length].time : null;

        if (!ts) continue;
        const x = xFor(slot);
        ctx.fillText(formatTime(ts), x, h - 10);
    }

    if (chartState.crosshair) {
        const cx = chartState.crosshair.x;
        const cy = chartState.crosshair.y;

        if (cx >= left && cx <= w - right && cy >= top && cy <= h - bottom) {
            ctx.strokeStyle = 'rgba(255,255,255,0.22)';
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(cx, top);
            ctx.lineTo(cx, h - bottom);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(left, cy);
            ctx.lineTo(w - right, cy);
            ctx.stroke();
            ctx.setLineDash([]);

            const priceAtY = priceForY(cy);
            ctx.fillStyle = '#333';
            ctx.fillRect(w - right + 2, cy - 9, right - 4, 18);
            ctx.fillStyle = '#fff';
            ctx.textAlign = 'left';
            ctx.fillText(formatPrice(priceAtY), w - right + 6, cy + 1);

            const slotFloat = start + ((cx - left) / plotW) * (count - 1);
            const slot = clamp(Math.round(slotFloat), 0, totalSlots - 1);

            let ts = null;
            if (slot < candles.length) ts = candles[slot].time;
            else ts = forecast[slot - candles.length] ? forecast[slot - candles.length].time : null;

            if (ts) {
                const label = formatTime(ts);
                ctx.font = '10px Arial';
                const tw = ctx.measureText(label).width + 12;
                ctx.fillStyle = '#333';
                ctx.fillRect(cx - tw / 2, h - bottom + 2, tw, 18);
                ctx.fillStyle = '#fff';
                ctx.textAlign = 'center';
                ctx.fillText(label, cx, h - bottom + 12);
            }
        }
    }

    chartState.lastRender = {
        totalSlots,
        left, right, top, bottom,
        plotW, plotH,
        minPrice, maxPrice,
        start, count,
        candles, forecast
    };
}

function setupChartInteractions() {
    const canvas = $('chartCanvas');
    if (!canvas) return;

    const zoomIn = $('chartZoomIn');
    const zoomOut = $('chartZoomOut');
    const resetBtn = $('chartReset');

    if (zoomIn) zoomIn.addEventListener('click', () => {
        if (!chartState.lastRender) return;
        setChartZoom(chartState.count * 0.75);
    });

    if (zoomOut) zoomOut.addEventListener('click', () => {
        if (!chartState.lastRender) return;
        setChartZoom(chartState.count * 1.35);
    });

    if (resetBtn) resetBtn.addEventListener('click', () => {
        resetChartView();
        if (lastAnalysis) drawChart(lastAnalysis);
    });

    canvas.addEventListener('wheel', (e) => {
        if (!chartState.lastRender) return;
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.15 : 0.85;
        setChartZoom(chartState.count * factor);
    }, { passive: false });

    canvas.addEventListener('pointerdown', (e) => {
        try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
        chartState.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (chartState.pointers.size === 1) {
            chartState.dragging = true;
            chartState.dragStartX = e.clientX;
            chartState.dragStartStart = chartState.start ?? 0;

            const rect = canvas.getBoundingClientRect();
            chartState.crosshair = {
                x: e.clientX - rect.left,
                y: e.clientY - rect.top
            };
        }

        if (chartState.pointers.size === 2) {
            chartState.dragging = false;
            const pts = [...chartState.pointers.values()];
            chartState.pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            chartState.pinchStartCount = chartState.count;
        }
    });

    canvas.addEventListener('pointermove', (e) => {
        const rect = canvas.getBoundingClientRect();
        const lx = e.clientX - rect.left;
        const ly = e.clientY - rect.top;

        if (chartState.pointers.has(e.pointerId)) {
            chartState.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }

        if (chartState.pointers.size === 2 && chartState.pinchStartDist > 0) {
            const pts = [...chartState.pointers.values()];
            const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            const scale = dist / chartState.pinchStartDist;

            if (scale > 0.1) {
                const lr = chartState.lastRender;
                const maxSlots = lr ? lr.totalSlots : 1000;
                const newCount = chartState.pinchStartCount / scale;

                chartState.count = clamp(Math.round(newCount), 16, maxSlots);
                chartState.start = clamp(
                    chartState.start ?? 0,
                    0,
                    Math.max(0, maxSlots - chartState.count)
                );

                if (lastAnalysis) drawChart(lastAnalysis);
            }
            return;
        }

        if (chartState.dragging && chartState.lastRender) {
            const dx = e.clientX - chartState.dragStartX;
            const lr = chartState.lastRender;

            if (lr.plotW > 10) {
                const deltaSlots = -(dx / lr.plotW) * chartState.count;
                const newStart = chartState.dragStartStart + deltaSlots;

                chartState.start = clamp(
                    Math.round(newStart),
                    0,
                    Math.max(0, lr.totalSlots - chartState.count)
                );

                if (lastAnalysis) drawChart(lastAnalysis);
            }
            return;
        }

        chartState.crosshair = { x: lx, y: ly };
        if (lastAnalysis) drawChart(lastAnalysis);
    });

    const release = (e) => {
        chartState.pointers.delete(e.pointerId);
        if (chartState.pointers.size === 0) {
            chartState.dragging = false;
            chartState.pinchStartDist = 0;
        }
    };

    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('lostpointercapture', release);

    canvas.addEventListener('pointerleave', () => {
        if (chartState.crosshair) {
            chartState.crosshair = null;
            if (lastAnalysis) drawChart(lastAnalysis);
        }
    });
}

/* ============================================================
   ANALYSIS UI
============================================================ */

function renderAnalysis(data) {
    const card = $('signalCard');
    const title = $('signalTitle');
    const conf = $('signalConfidence');
    const summary = $('signalSummary');
    const price = $('signalPrice');
    const target = $('signalTarget');
    const change = $('signalChange');
    const rsi = $('signalRsi');
    const support = $('signalSupport');
    const resistance = $('signalResistance');
    const ema = $('signalEma');
    const macd = $('signalMacd');
    const reasons = $('signalReasons');
    const source = $('analysisSource');
    const status = $('analysisStatus');

    if (card) {
        card.className = 'signal-card ' +
            (data.direction === 'BULLISH' ? 'bullish' :
                data.direction === 'BEARISH' ? 'bearish' : 'neutral');
    }

    if (title) title.textContent = data.direction_ru;
    if (conf) conf.textContent = data.confidence + '%';
    if (summary) summary.textContent = data.summary || '';
    if (price) price.textContent = formatPrice(data.price);
    if (target) target.textContent = formatPrice(data.target_price);

    if (change) {
        change.textContent = (data.expected_change_pct >= 0 ? '+' : '') + data.expected_change_pct + '%';
        change.className = data.expected_change_pct >= 0 ? 'positive' : 'negative';
    }

    if (rsi) rsi.textContent = data.indicators ? data.indicators.rsi : '—';
    if (support) support.textContent = formatPrice(data.support);
    if (resistance) resistance.textContent = formatPrice(data.resistance);

    if (ema && data.indicators) {
        ema.textContent = formatPrice(data.indicators.ema9) + ' / ' +
            formatPrice(data.indicators.ema21) + ' / ' +
            formatPrice(data.indicators.ema50);
    }

    if (macd && data.indicators) {
        macd.textContent = 'ATR ' + formatPrice(data.atr) +
            ' · MACD ' + formatPrice(data.indicators.macd);
    }

    if (reasons) {
        reasons.innerHTML = Array.isArray(data.reasons) && data.reasons.length
            ? '<ul>' + data.reasons.map(r => '<li>' + escapeHTML(r) + '</li>').join('') + '</ul>'
            : '<p class="muted">Факторы не получены.</p>';
    }

    if (source) source.textContent = 'Источник: ' + (data.source || '—');
    if (status) status.textContent = 'Обновлено: ' + new Date(data.updated_at).toLocaleString('ru-RU');

    const homeForecast = $('homeLastForecast');
    if (homeForecast) {
        homeForecast.innerHTML =
            '<h3>' + escapeHTML(data.direction_ru) + ' · ' + escapeHTML(data.symbol) +
            ' (' + escapeHTML(data.interval) + ')</h3>' +
            '<p>' + escapeHTML(data.summary || '') + '</p>' +
            '<button onclick="showPage(\'analysis\')">Открыть анализ</button>';
    }
}

async function runAnalysis() {
    const symbolEl = $('analysisSymbol');
    const intervalEl = $('analysisInterval');
    const statusEl = $('analysisStatus');
    const runBtn = $('runAnalysisButton');
    const announceBtn = $('announceAnalysisButton');

    if (!symbolEl || !intervalEl) return;

    const symbol = symbolEl.value;
    const interval = intervalEl.value;

    if (runBtn) runBtn.disabled = true;
    if (announceBtn) announceBtn.disabled = true;
    if (statusEl) statusEl.textContent = 'Запрос анализа...';

    try {
        const data = await analyzeMarket(symbol, interval);
        lastAnalysis = data;

        resetChartView();
        renderAnalysis(data);
        drawChart(data);

        const auto = $('autoVoiceToggle');
        if (auto && auto.checked) speakForecast(data);
    } catch (error) {
        if (statusEl) statusEl.textContent = 'Ошибка анализа: ' + error.message;
        flashMessage('Ошибка анализа: ' + error.message);
    } finally {
        if (runBtn) runBtn.disabled = false;
        if (announceBtn) announceBtn.disabled = false;
    }
}

function quickAnalyze(symbol) {
    const select = $('analysisSymbol');
    if (select && [...select.options].some(o => o.value === symbol)) {
        select.value = symbol;
    }
    showPage('analysis');
    runAnalysis();
}

/* ============================================================
   SCANNER
============================================================ */

async function mapLimit(items, limit, fn) {
    const results = new Array(items.length);
    let index = 0;

    async function worker() {
        while (true) {
            const i = index++;
            if (i >= items.length) break;
            results[i] = await fn(items[i], i);
        }
    }

    const workers = [];
    for (let i = 0; i < Math.min(limit, items.length); i++) workers.push(worker());
    await Promise.all(workers);
    return results;
}

function scanItemRow(item) {
    const cls = item.direction === 'BULLISH' ? 'positive' :
        item.direction === 'BEARISH' ? 'negative' : 'muted';

    const sub = item.error
        ? '<small class="negative">ошибка</small>'
        : '<small class="' + cls + '">' +
          (item.direction === 'BULLISH' ? 'БЫЧИЙ' :
           item.direction === 'BEARISH' ? 'МЕДВЕЖИЙ' : 'БОКОВИК') +
          ' · ' + escapeHTML(item.confidence) + '%</small>';

    return `
        <div class="asset-row">
            <div class="asset-icon">${item.direction === 'BULLISH' ? '▲' : item.direction === 'BEARISH' ? '▼' : '•'}</div>
            <div class="asset-info">
                <strong>${escapeHTML(item.name || item.symbol)}</strong>
                <small>${escapeHTML(item.symbol)} · score ${escapeHTML(item.score)}</small>
            </div>
            <div class="asset-price">
                <strong>${formatPrice(item.price)}</strong>
                ${sub}
            </div>
            <button class="mini-btn" onclick="quickAnalyze('${item.symbol}')">Анализ</button>
        </div>
    `;
}

function renderScanner(data) {
    const totalEl = $('scanTotalCount');
    const bullEl = $('scanBullCount');
    const bearEl = $('scanBearCount');
    const neutralEl = $('scanNeutralCount');
    const bullList = $('scanBullishList');
    const bearList = $('scanBearishList');
    const allList = $('scanAllList');
    const updatedAt = $('scanUpdatedAt');
    const status = $('scanStatus');

    if (totalEl) totalEl.textContent = data.total ?? '—';
    if (bullEl) bullEl.textContent = data.bullish_count ?? '—';
    if (bearEl) bearEl.textContent = data.bearish_count ?? '—';
    if (neutralEl) neutralEl.textContent = data.neutral_count ?? '—';

    const bullItems = data.top_bullish || [];
    const bearItems = data.top_bearish || [];
    const allItems = data.items || [];

    if (bullList) {
        bullList.innerHTML = bullItems.length
            ? bullItems.map(scanItemRow).join('')
            : '<div class="empty-state"><span>◎</span><strong>Бычьих сигналов нет</strong><small>Все активы нейтральны или медвежьи</small></div>';
    }

    if (bearList) {
        bearList.innerHTML = bearItems.length
            ? bearItems.map(scanItemRow).join('')
            : '<div class="empty-state"><span>◎</span><strong>Медвежьих сигналов нет</strong><small>Все активы нейтральны или бычьи</small></div>';
    }

    if (allList) {
        allList.innerHTML = allItems.length
            ? allItems.map(scanItemRow).join('')
            : '<div class="empty-state"><span>▤</span><strong>Нет данных</strong><small>Запусти сканирование</small></div>';
    }

    if (updatedAt) {
        updatedAt.textContent = data.updated_at
            ? 'Обновлено: ' + new Date(data.updated_at).toLocaleString('ru-RU')
            : '—';
    }

    if (status) {
        status.textContent = 'Сканирование завершено · интервал ' + data.interval;
    }
}

async function runMarketScan() {
    const intervalEl = $('scannerInterval');
    const runBtn = $('runScanButton');
    const statusEl = $('scanStatus');

    const interval = intervalEl ? intervalEl.value : '15m';
    const symbols = Object.keys(CRYPTO).concat(Object.keys(MOEX));

    if (runBtn) runBtn.disabled = true;
    if (statusEl) statusEl.textContent = 'Сканирование всего рынка...';

    try {
        const items = await mapLimit(symbols, 3, async (symbol) => {
            try {
                const res = await analyzeMarket(symbol, interval);
                return {
                    symbol: res.symbol,
                    name: res.name,
                    direction: res.direction,
                    direction_ru: res.direction_ru,
                    score: res.score,
                    confidence: res.confidence,
                    price: res.price,
                    target_price: res.target_price,
                    expected_change_pct: res.expected_change_pct,
                    rsi: res.indicators.rsi,
                    change_percent: res.change_percent,
                    source: res.source,
                    error: null
                };
            } catch (error) {
                return {
                    symbol,
                    name: assetName(symbol),
                    direction: 'NEUTRAL',
                    direction_ru: 'НЕТ ДАННЫХ',
                    score: 0,
                    confidence: 0,
                    price: 0,
                    target_price: 0,
                    expected_change_pct: 0,
                    rsi: 0,
                    change_percent: 0,
                    source: 'error',
                    error: error.message
                };
            }
        });

        items.sort((a, b) => b.score - a.score);

        const bullish = items.filter(x => x.direction === 'BULLISH');
        const bearish = items.filter(x => x.direction === 'BEARISH').sort((a, b) => a.score - b.score);
        const neutral = items.filter(x => x.direction === 'NEUTRAL');

        lastScan = {
            interval,
            updated_at: new Date().toISOString(),
            total: items.length,
            bullish_count: bullish.length,
            bearish_count: bearish.length,
            neutral_count: neutral.length,
            top_bullish: bullish.slice(0, 8),
            top_bearish: bearish.slice(0, 8),
            items
        };

        renderScanner(lastScan);
        flashMessage('Сканер: бычьих ' + bullish.length + ', медвежьих ' + bearish.length);
    } catch (error) {
        if (statusEl) statusEl.textContent = 'Ошибка сканера: ' + error.message;
        flashMessage('Ошибка сканера: ' + error.message);
    } finally {
        if (runBtn) runBtn.disabled = false;
    }
}

function speakScanTop() {
    if (!lastScan) {
        flashMessage('Сначала запусти сканирование');
        return;
    }

    const bull = (lastScan.top_bullish || []).slice(0, 3);
    const bear = (lastScan.top_bearish || []).slice(0, 3);

    const bullText = bull.length
        ? bull.map(x => x.name + ', уверенность ' + Math.round(x.confidence) + ' процентов').join('; ')
        : 'бычьих сигналов нет';

    const bearText = bear.length
        ? bear.map(x => x.name + ', уверенность ' + Math.round(x.confidence) + ' процентов').join('; ')
        : 'медвежьих сигналов нет';

    speakText(
        'Сканирование рынка завершено. Всего активов ' + lastScan.total + '. ' +
        'Бычьих ' + lastScan.bullish_count + ', медвежьих ' + lastScan.bearish_count + '. ' +
        'Топ роста: ' + bullText + '. Топ падения: ' + bearText + '.'
    );
}

/* ============================================================
   MARKET
============================================================ */

async function loadMarketPrices() {
    const container = $('marketList');
    if (!container) return;

    const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'SBER', 'GAZP'];

    const results = await Promise.all(symbols.map(async (symbol) => {
        try {
            const p = await fetchPrice(symbol);
            return { symbol, price: p.price, source: p.source, error: null };
        } catch (error) {
            return { symbol, price: null, source: 'нет данных', error: error.message };
        }
    }));

    container.innerHTML = results.map(r => `
        <div class="asset-row">
            <div class="asset-icon">${iconFor(r.symbol)}</div>
            <div class="asset-info">
                <strong>${escapeHTML(assetName(r.symbol))}</strong>
                <small>${escapeHTML(r.symbol)}</small>
            </div>
            <div class="asset-price">
                <strong>${r.price != null ? formatPrice(r.price) : '—'}</strong>
                <small class="muted">${escapeHTML(r.source)}</small>
            </div>
            <button class="mini-btn" onclick="quickAnalyze('${r.symbol}')">Анализ</button>
        </div>
    `).join('');
}

async function loadUsdRub() {
    const valueEl = $('usdRubValue');
    const metaEl = $('usdRubMeta');

    try {
        const data = await fetchJson('https://open.er-api.com/v6/latest/USD', 10000);
        const rate = data && data.rates ? data.rates.RUB : null;

        if (!rate) throw new Error('Курс не найден');

        if (valueEl) valueEl.textContent = '1 USD = ' + Number(rate).toFixed(2) + ' RUB';
        if (metaEl) metaEl.textContent = 'Источник: ExchangeRate-API';
    } catch (error) {
        if (valueEl) valueEl.textContent = 'Курс недоступен';
        if (metaEl) metaEl.textContent = error.message;
    }
}

/* ============================================================
   NEWS
============================================================ */

async function loadNews() {
    const container = $('newsList');
    if (!container) return;

    container.innerHTML = '<p class="muted">Загрузка новостей...</p>';

    const feeds = [
        { name: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
        { name: 'Cointelegraph', url: 'https://cointelegraph.com/rss' }
    ];

    const items = [];

    for (const feed of feeds) {
        try {
            const raw = await fetchText(ALLORIGINS + encodeURIComponent(feed.url), 10000);
            const xml = new DOMParser().parseFromString(raw, 'text/xml');
            const nodes = xml.querySelectorAll('item');

            for (let i = 0; i < Math.min(nodes.length, 10); i++) {
                const node = nodes[i];
                const title = node.querySelector('title')?.textContent || 'Без заголовка';
                const link = node.querySelector('link')?.textContent || '';
                const description = node.querySelector('description')?.textContent || '';

                items.push({
                    title: title.trim(),
                    source: feed.name,
                    url: link.trim(),
                    description: description.trim()
                });
            }
        } catch (error) {
            console.warn('News feed failed:', feed.name, error);
        }
    }

    if (!items.length) {
        container.innerHTML = '<p class="muted">Новости недоступны (CORS или сеть). Попробуй позже.</p>';
        return;
    }

    container.innerHTML = items.slice(0, 20).map(item => `
        <div class="lesson-card">
            <div class="lesson-head">
                <h3>${escapeHTML(item.title)}</h3>
                <span class="muted">${escapeHTML(item.source)}</span>
            </div>
            <p>${escapeHTML((item.description || '').slice(0, 220))}</p>
            ${item.url ? `<p><a href="${escapeHTML(item.url)}" target="_blank" rel="noopener" style="color:#ddd;">Читать →</a></p>` : ''}
        </div>
    `).join('');
}

/* ============================================================
   LEARNING
============================================================ */

function loadLearningProgress() {
    let data = {};
    try {
        data = JSON.parse(localStorage.getItem('ty_learning') || '{}');
    } catch (e) {}
    applyLearningProgress(data);
}

function applyLearningProgress(data) {
    if (!data) {
        try {
            data = JSON.parse(localStorage.getItem('ty_learning') || '{}');
        } catch (e) {
            data = {};
        }
    }

    const cards = document.querySelectorAll('.lesson-card[data-lesson]');
    let doneCount = 0;

    cards.forEach(card => {
        const id = card.getAttribute('data-lesson');
        const done = Boolean(data[id]);

        if (done) {
            doneCount++;
            card.classList.add('done');
        } else {
            card.classList.remove('done');
        }

        const button = card.querySelector('.lesson-complete');
        if (button) {
            button.textContent = done ? 'Пройдено' : 'Отметить';
            button.disabled = done;
        }
    });

    const label = $('learningProgressLabel');
    if (label) label.textContent = doneCount + ' / ' + cards.length;
}

function completeLesson(lessonId) {
    let data = {};
    try {
        data = JSON.parse(localStorage.getItem('ty_learning') || '{}');
    } catch (e) {}

    data[lessonId] = true;
    localStorage.setItem('ty_learning', JSON.stringify(data));
    applyLearningProgress(data);
    flashMessage('Урок отмечен как пройденный');
}

/* ============================================================
   VOICE
============================================================ */

function loadVoices() {
    const select = $('voiceSelect');
    if (!select) return;

    if (!('speechSynthesis' in window)) {
        select.innerHTML = '<option value="">Синтез речи недоступен</option>';
        return;
    }

    const all = speechSynthesis.getVoices();
    voices = all.slice().sort((a, b) => {
        const ar = (a.lang || '').toLowerCase().startsWith('ru');
        const br = (b.lang || '').toLowerCase().startsWith('ru');
        if (ar && !br) return -1;
        if (!ar && br) return 1;
        return (a.name || '').localeCompare(b.name || '');
    });

    const saved = localStorage.getItem('ty_voice');
    select.innerHTML = '';

    if (!voices.length) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Системный голос недоступен';
        select.appendChild(opt);
        return;
    }

    voices.forEach(voice => {
        const opt = document.createElement('option');
        opt.value = voice.voiceURI;
        opt.textContent = voice.name + ' (' + voice.lang + ')';
        select.appendChild(opt);
    });

    if (saved && [...select.options].some(o => o.value === saved)) {
        select.value = saved;
    }
}

function speakText(text) {
    if (!('speechSynthesis' in window)) {
        flashMessage('Синтез речи не поддерживается');
        return;
    }
    if (!text) return;

    if (!voices.length) loadVoices();

    try {
        if (speechSynthesis.speaking || speechSynthesis.pending) {
            speechSynthesis.cancel();
        }

        const utterance = new SpeechSynthesisUtterance(text);
        const select = $('voiceSelect');
        const rateEl = $('voiceRate');
        const pitchEl = $('voicePitch');

        const voiceURI = select ? select.value : '';
        let voice = voices.find(v => v.voiceURI === voiceURI);

        if (!voice && voices.length) voice = voices[0];

        if (voice) {
            utterance.voice = voice;
            utterance.lang = voice.lang || 'ru-RU';
        } else {
            utterance.lang = 'ru-RU';
        }

        utterance.rate = rateEl ? Number(rateEl.value) || 1 : 1;
        utterance.pitch = pitchEl ? Number(pitchEl.value) || 1 : 1;
        utterance.volume = 1;

        utterance.onstart = () => flashMessage('Озвучка запущена');
        utterance.onerror = (e) => flashMessage('Ошибка TTS: ' + (e.error || 'unknown'));

        speechSynthesis.speak(utterance);

        if (speechSynthesis.paused) speechSynthesis.resume();
    } catch (error) {
        flashMessage('Ошибка TTS: ' + error.message);
    }
}

function speakForecast(data) {
    if (!data) {
        flashMessage('Сначала запусти анализ');
        return;
    }

    speakText(
        (data.name || data.symbol) + '. Таймфрейм ' + data.interval + '. ' +
        'Прогноз: ' + data.direction_ru + '. ' +
        'Уверенность ' + Math.round(data.confidence) + ' процентов. ' +
        'Цена ' + formatPrice(data.price) + '. ' +
        'Цель ' + formatPrice(data.target_price) + '. ' +
        'Ожидаемое изменение ' + (data.expected_change_pct >= 0 ? 'плюс ' : 'минус ') +
        Math.abs(data.expected_change_pct) + ' процентов.'
    );
}

function setupVoiceControls() {
    const select = $('voiceSelect');
    const rateEl = $('voiceRate');
    const pitchEl = $('voicePitch');
    const rateValue = $('voiceRateValue');
    const pitchValue = $('voicePitchValue');
    const testButton = $('testVoiceButton');
    const announceButton = $('announceLastForecastButton');
    const autoToggle = $('autoVoiceToggle');

    if (rateEl) {
        const saved = localStorage.getItem('ty_voice_rate');
        if (saved) rateEl.value = saved;
        if (rateValue) rateValue.textContent = Number(rateEl.value).toFixed(1);
    }

    if (pitchEl) {
        const saved = localStorage.getItem('ty_voice_pitch');
        if (saved) pitchEl.value = saved;
        if (pitchValue) pitchValue.textContent = Number(pitchEl.value).toFixed(1);
    }

    if (autoToggle) {
        autoToggle.checked = localStorage.getItem('ty_voice_auto') === '1';
    }

    if (select) {
        select.addEventListener('change', () => {
            localStorage.setItem('ty_voice', select.value);
        });
    }

    if (rateEl) {
        rateEl.addEventListener('input', () => {
            if (rateValue) rateValue.textContent = Number(rateEl.value).toFixed(1);
            localStorage.setItem('ty_voice_rate', rateEl.value);
        });
    }

    if (pitchEl) {
        pitchEl.addEventListener('input', () => {
            if (pitchValue) pitchValue.textContent = Number(pitchEl.value).toFixed(1);
            localStorage.setItem('ty_voice_pitch', pitchEl.value);
        });
    }

    if (autoToggle) {
        autoToggle.addEventListener('change', () => {
            localStorage.setItem('ty_voice_auto', autoToggle.checked ? '1' : '0');
        });
    }

    if (testButton) {
        testButton.addEventListener('click', () => {
            speakText('Trading Yang 7 PRO. Проверка голоса. Анализ графиков готов к работе.');
        });
    }

    if (announceButton) {
        announceButton.addEventListener('click', () => speakForecast(lastAnalysis));
    }

    if ('speechSynthesis' in window) {
        speechSynthesis.onvoiceschanged = () => loadVoices();
        loadVoices();
    }
}

/* ============================================================
   DEMO ACCOUNT
============================================================ */

const ACCOUNT_KEY = 'ty_account_v1';
const INITIAL_BALANCE = 45000;

const assets = {
    BTC: { name: 'Bitcoin', price: 68250 },
    ETH: { name: 'Ethereum', price: 3420 },
    XAU: { name: 'Gold', price: 2350 },
    EUR: { name: 'Euro', price: 1.085 }
};

let account = loadAccount();

function loadAccount() {
    try {
        const saved = localStorage.getItem(ACCOUNT_KEY);
        if (saved) {
            const parsed = JSON.parse(saved);
            if (typeof parsed.cash === 'number' && Array.isArray(parsed.positions) && Array.isArray(parsed.history)) {
                return parsed;
            }
        }
    } catch (e) {}
    return { cash: INITIAL_BALANCE, positions: [], history: [], realizedProfit: 0 };
}

function saveAccount() {
    localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
}

function getPositionValue(pos) {
    return pos.quantity * (assets[pos.symbol] ? assets[pos.symbol].price : 0);
}

function getTotalBalance() {
    return account.cash + account.positions.reduce((t, p) => t + getPositionValue(p), 0);
}

function updateDashboard() {
    const balance = getTotalBalance();
    const profit = balance - INITIAL_BALANCE;

    const demoBalance = $('demoBalance');
    const demoProfit = $('demoProfit');
    const trainingBalance = $('trainingBalance');
    const profileBalance = $('profileBalance');
    const profileOps = $('profileOps');

    if (demoBalance) demoBalance.textContent = formatMoney(balance);
    if (trainingBalance) trainingBalance.textContent = formatMoney(balance);

    if (demoProfit) {
        demoProfit.textContent = (profit >= 0 ? '+' : '') + formatMoney(profit) +
            ' (' + (profit / INITIAL_BALANCE * 100).toFixed(2) + '%)';
        demoProfit.className = profit >= 0 ? 'positive' : 'negative';
    }

    if (profileBalance) profileBalance.textContent = 'Баланс: ' + formatMoney(balance);
    if (profileOps) profileOps.textContent =
        'Операций: ' + account.history.length + ' · Открытых позиций: ' + account.positions.length;

    renderPositions();
    renderHistory();
}

function renderPositions() {
    const container = $('demoPositions');
    if (!container) return;

    if (!account.positions.length) {
        container.innerHTML = '<div class="empty-state"><span>▤</span><strong>Нет открытых позиций</strong><small>Открытые виртуальные позиции появятся здесь</small></div>';
        return;
    }

    container.innerHTML = account.positions.map(pos => {
        const asset = assets[pos.symbol];
        const current = getPositionValue(pos);
        const profit = current - pos.invested;

        return `
            <div class="info-card">
                <h3>${escapeHTML(asset.name)} (${pos.symbol})</h3>
                <p>Первоначальная сумма: ${formatMoney(pos.invested)}</p>
                <p>Текущая стоимость: ${formatMoney(current)}</p>
                <p class="${profit >= 0 ? 'positive' : 'negative'}">
                    Результат: ${profit >= 0 ? '+' : ''}${formatMoney(profit)}
                </p>
                <button onclick="closeDemoPosition('${pos.id}')">Закрыть демо-позицию</button>
            </div>
        `;
    }).join('');
}

function renderHistory() {
    const container = $('recentOperations');
    if (!container) return;

    if (!account.history.length) {
        container.className = 'empty-state';
        container.innerHTML = '<span>▤</span><strong>Пока нет операций</strong><small>Твои демо-операции появятся здесь</small>';
        return;
    }

    container.className = 'asset-list';
    container.innerHTML = account.history.slice(0, 8).map(item => `
        <div class="asset-row">
            <div class="asset-icon">${item.type === 'OPEN' ? '↗' : '↘'}</div>
            <div class="asset-info">
                <strong>${item.type === 'OPEN' ? 'Открытие' : 'Закрытие'} · ${escapeHTML(item.symbol)}</strong>
                <small>${escapeHTML(item.date)}</small>
            </div>
            <div class="asset-price">
                <strong>${formatMoney(item.amount)}</strong>
                <small>${item.type === 'OPEN' ? 'Демо' : 'Результат: ' + formatMoney(item.profit || 0)}</small>
            </div>
        </div>
    `).join('');
}

function addHistory(type, symbol, amount, profit) {
    account.history.unshift({
        type,
        symbol,
        amount,
        profit: profit || 0,
        date: new Date().toLocaleString('ru-RU')
    });
    account.history = account.history.slice(0, 100);
}

function openDemoPosition() {
    const symbolInput = $('demoAsset');
    const amountInput = $('demoAmount');
    if (!symbolInput || !amountInput) return;

    const symbol = symbolInput.value;
    const amount = Number(amountInput.value);

    if (!assets[symbol]) { alert('Выбери актив.'); return; }
    if (!Number.isFinite(amount) || amount <= 0) { alert('Введи корректную сумму.'); return; }
    if (amount > account.cash) { alert('Недостаточно виртуальных средств.'); return; }

    const price = assets[symbol].price;
    const pos = {
        id: Date.now().toString() + Math.random().toString(16).slice(2),
        symbol,
        invested: amount,
        entryPrice: price,
        quantity: amount / price
    };

    account.cash -= amount;
    account.positions.push(pos);
    addHistory('OPEN', symbol, amount, 0);
    saveAccount();
    updateDashboard();
    amountInput.value = '';
    alert('Виртуальная позиция открыта!');
}

function closeDemoPosition(id) {
    const index = account.positions.findIndex(p => p.id === id);
    if (index === -1) return;

    const pos = account.positions[index];
    const current = getPositionValue(pos);
    const profit = current - pos.invested;

    account.cash += current;
    account.positions.splice(index, 1);
    addHistory('CLOSE', pos.symbol, current, profit);
    account.realizedProfit = (account.realizedProfit || 0) + profit;

    saveAccount();
    updateDashboard();
}

function updateDemoPrices() {
    Object.keys(assets).forEach(symbol => {
        const move = (Math.random() - 0.5) * 0.02;
        assets[symbol].price *= (1 + move);
        assets[symbol].price = Number(assets[symbol].price.toFixed(4));
    });
    renderDemoPrices();
    updateDashboard();
}

function renderDemoPrices() {
    const container = $('demoPrices');
    if (!container) return;

    container.innerHTML = Object.entries(assets).map(([symbol, asset]) => `
        <div class="asset-row">
            <div class="asset-icon">${symbol === 'BTC' ? '₿' : symbol === 'ETH' ? 'Ξ' : symbol === 'XAU' ? '$' : '€'}</div>
            <div class="asset-info">
                <strong>${asset.name}</strong>
                <small>${symbol}</small>
            </div>
            <div class="asset-price">
                <strong>${formatMoney(asset.price)}</strong>
                <small class="muted">Учебная цена</small>
            </div>
        </div>
    `).join('');
}

function drawTrainingChart(data) {
    const canvas = $('trainingChartCanvas');
    if (!canvas) return;

    const page = $('training');
    if (!page || !page.classList.contains('active')) return;

    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) {
        setTimeout(() => drawTrainingChart(data), 120);
        return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const w = rect.width;
    const h = rect.height;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0b0b0b';
    ctx.fillRect(0, 0, w, h);

    if (!data || !Array.isArray(data.candles) || data.candles.length < 2) {
        ctx.fillStyle = '#929292';
        ctx.font = '13px Arial';
        ctx.textAlign = 'center';
        ctx.fillText('Нет данных графика', w / 2, h / 2);
        ctx.textAlign = 'left';
        return;
    }

    const candles = data.candles.slice(-80);
    const closes = candles.map(c => c.close);
    const ema9 = calcEMA(closes, 9);
    const ema21 = calcEMA(closes, 21);

    let minPrice = Infinity;
    let maxPrice = -Infinity;
    for (const c of candles) {
        minPrice = Math.min(minPrice, c.low);
        maxPrice = Math.max(maxPrice, c.high);
    }

    const pad = (maxPrice - minPrice) * 0.08 || Math.abs(maxPrice) * 0.02 || 1;
    minPrice -= pad;
    maxPrice += pad;

    const left = 8;
    const right = 58;
    const top = 12;
    const bottom = 22;
    const plotW = w - left - right;
    const plotH = h - top - bottom;

    const xFor = (i) => {
        if (candles.length <= 1) return left;
        return left + (i / (candles.length - 1)) * plotW;
    };

    const yFor = (price) => {
        const ratio = (price - minPrice) / (maxPrice - minPrice || 1);
        return top + (1 - ratio) * plotH;
    };

    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 5]);

    for (let i = 0; i <= 4; i++) {
        const y = top + (plotH / 4) * i;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(w - right, y);
        ctx.stroke();

        const p = maxPrice - ((maxPrice - minPrice) / 4) * i;
        ctx.fillStyle = '#8a8a8a';
        ctx.font = '10px Arial';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(formatPrice(p), w - right + 6, y);
    }

    ctx.setLineDash([]);

    const slotW = plotW / Math.max(1, candles.length);
    const bodyW = Math.max(1.5, Math.min(9, slotW * 0.6));

    for (let i = 0; i < candles.length; i++) {
        const c = candles[i];
        const x = xFor(i);
        const yHigh = yFor(c.high);
        const yLow = yFor(c.low);
        const yOpen = yFor(c.open);
        const yClose = yFor(c.close);
        const up = c.close >= c.open;

        ctx.strokeStyle = up ? '#6fbf8b' : '#c96b6b';
        ctx.fillStyle = up ? '#6fbf8b' : '#c96b6b';
        ctx.lineWidth = 1;

        ctx.beginPath();
        ctx.moveTo(x, yHigh);
        ctx.lineTo(x, yLow);
        ctx.stroke();

        const bodyTop = Math.min(yOpen, yClose);
        const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
        ctx.fillRect(x - bodyW / 2, bodyTop, bodyW, bodyH);
    }

    for (const [arr, color] of [[ema9, '#5b9bd5'], [ema21, '#2f7fbf']]) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.3;
        ctx.beginPath();

        for (let i = 0; i < candles.length; i++) {
            const x = xFor(i);
            const y = yFor(arr[i]);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();
    }

    const last = candles[candles.length - 1];
    const lastPrice = last.close;
    const lastY = yFor(lastPrice);

    ctx.strokeStyle = 'rgba(217,83,79,0.8)';
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(left, lastY);
    ctx.lineTo(w - right, lastY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#d9534f';
    ctx.fillRect(w - right + 2, lastY - 9, right - 4, 18);
    ctx.fillStyle = '#fff';
    ctx.font = '10px Arial';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatPrice(lastPrice), w - right + 6, lastY + 1);
}

async function loadTrainingChart() {
    const canvas = $('trainingChartCanvas');
    if (!canvas) return;

    try {
        const data = await analyzeMarket('BTCUSDT', '15m');
        trainingChartData = data;

        if (data && Number.isFinite(Number(data.price))) {
            assets.BTC.price = Number(data.price);
            updateDashboard();
        }

        drawTrainingChart(data);
    } catch (error) {
        flashMessage('Не удалось загрузить график: ' + error.message);
    }
}

function setupDemoTrading() {
    const training = $('training');
    const panel = $('demoTradePanel');
    if (!training || !panel) return;

    panel.innerHTML = `
        <div class="section-heading">
            <h2>Реальный график · BTCUSDT</h2>
            <button id="trainingChartRefresh" class="text-button">Обновить</button>
        </div>

        <div class="chart-wrap" style="height:260px;">
            <canvas id="trainingChartCanvas"></canvas>
        </div>

        <div class="info-card">
            <h3>Новая виртуальная позиция</h3>
            <p>Выбери актив и размер учебной операции. Ставки виртуальные, график реальный.</p>

            <label for="demoAsset">Учебный актив</label>
            <select id="demoAsset">
                <option value="BTC">Bitcoin (BTC)</option>
                <option value="ETH">Ethereum (ETH)</option>
                <option value="XAU">Gold (XAU)</option>
                <option value="EUR">Euro (EUR)</option>
            </select>

            <label for="demoAmount">Виртуальная сумма ($)</label>
            <input id="demoAmount" type="number" min="1" step="1" placeholder="Например, 100">

            <button id="openDemoButton">Открыть виртуальную позицию</button>

            <p class="muted">Реальные деньги и биржевые заявки не используются.</p>
        </div>

        <div class="section-heading">
            <h2>Учебные котировки</h2>
            <button id="updatePricesButton" class="text-button">Обновить цены</button>
        </div>

        <div id="demoPrices" class="asset-list"></div>

        <div class="section-heading">
            <h2>Открытые позиции</h2>
        </div>

        <div id="demoPositions"></div>
    `;

    $('openDemoButton')?.addEventListener('click', openDemoPosition);
    $('updatePricesButton')?.addEventListener('click', updateDemoPrices);
    $('trainingChartRefresh')?.addEventListener('click', loadTrainingChart);

    renderDemoPrices();
    updateDashboard();
}

/* ============================================================
   PWA
============================================================ */

function setupPwa() {
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(err => {
            console.warn('SW register failed:', err);
        });
    }

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
    });

    window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        flashMessage('Приложение установлено');
    });

    const installBtn = $('installPwaButton');
    if (installBtn) {
        installBtn.addEventListener('click', async () => {
            if (deferredInstallPrompt) {
                deferredInstallPrompt.prompt();
                try { await deferredInstallPrompt.userChoice; } catch (e) {}
                deferredInstallPrompt = null;
            } else {
                flashMessage('В Chrome: меню ⋮ → «Установить приложение»');
            }
        });
    }
}

/* ============================================================
   SPLASH
============================================================ */

function startSplash() {
    const splash = $('splash');
    const canvas = $('splashCanvas');
    if (!splash || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) { splash.classList.add('hide'); return; }

    let w = 0;
    let h = 0;
    let dpr = 1;
    let bills = [];
    const startTime = performance.now();
    let animationFrame = null;
    let safetyTimer = null;
    let finished = false;
    const duration = 5300;

    function resize() {
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        w = window.innerWidth;
        h = window.innerHeight;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    window.addEventListener('resize', resize);
    resize();

    function drawGrid() {
        ctx.save();
        ctx.strokeStyle = 'rgba(170,170,170,0.055)';
        ctx.lineWidth = 1;
        const step = 42;
        for (let x = 0; x < w; x += step) {
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, h);
            ctx.stroke();
        }
        for (let y = 0; y < h; y += step) {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
        }
        ctx.restore();
    }

    function drawBill(x, y, s, a) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(a);
        ctx.scale(s, s);

        const p = 3;
        const pattern = [
            '00111111111100',
            '01111111111110',
            '11000011000011',
            '11011011011011',
            '11011011011011',
            '11000011100011',
            '11111111111111',
            '11100111100111',
            '11011011011011',
            '11011011011011',
            '11000011000011',
            '01111111111110',
            '00111111111100'
        ];

        for (let r = 0; r < pattern.length; r++) {
            for (let c = 0; c < pattern[r].length; c++) {
                if (pattern[r][c] === '1') {
                    ctx.fillStyle = (r === 0 || r === 12 || c === 0 || c === 13)
                        ? '#d3e5c9'
                        : '#70aa8e';
                    ctx.fillRect(c * p, r * p, p, p);
                }
            }
        }

        ctx.fillStyle = '#e3f0d6';
        ctx.fillRect(18, 12, 6, 15);
        ctx.restore();
    }

    const candles = [];

    function createCandles() {
        candles.length = 0;
        const count = 7;
        const centerX = w / 2;
        const spacing = Math.min(42, w / 10);
        const baseY = h * 0.58;

        for (let i = 0; i < count; i++) {
            const height = 30 + i * 14 + Math.random() * 10;
            candles.push({
                x: centerX + (i - 3) * spacing,
                top: baseY - height,
                bottom: baseY - height * 0.2,
                wickTop: baseY - height - 13,
                wickBottom: baseY + 13,
                white: i % 2 === 0
            });
        }
    }

    createCandles();

    function drawCandles(progress) {
        const reveal = progress * 7;
        candles.forEach((candle, index) => {
            const local = Math.max(0, Math.min(1, reveal - index));
            if (local <= 0) return;

            const height = candle.bottom - candle.top;
            ctx.save();
            ctx.globalAlpha = local;
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#e8e8e8';
            ctx.beginPath();
            ctx.moveTo(candle.x, candle.wickTop);
            ctx.lineTo(candle.x, candle.wickBottom);
            ctx.stroke();

            ctx.fillStyle = candle.white ? '#f2f2f2' : '#111111';
            ctx.strokeStyle = '#f2f2f2';
            ctx.fillRect(candle.x - 7, candle.bottom - height * local, 14, height * local);

            if (!candle.white) {
                ctx.strokeRect(candle.x - 7, candle.bottom - height * local, 14, height * local);
            }

            ctx.restore();
        });
    }

    function drawLine(progress) {
        const points = [];
        const count = 30;
        const startX = w * 0.22;
        const endX = w * 0.78;

        for (let i = 0; i < count; i++) {
            const t = i / (count - 1);
            const x = startX + (endX - startX) * t;
            const trend = h * 0.43 - t * h * 0.13;
            const wave = Math.sin(t * 17) * 13 + Math.sin(t * 39) * 5;
            points.push({ x, y: trend + wave });
        }

        const visible = Math.max(1, Math.floor(points.length * progress));
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < visible; i++) ctx.lineTo(points[i].x, points[i].y);
        ctx.strokeStyle = 'rgba(220,220,220,0.9)';
        ctx.lineWidth = 2;
        ctx.shadowColor = 'rgba(220,220,220,0.3)';
        ctx.shadowBlur = 10;
        ctx.stroke();
        ctx.restore();
    }

    function finishSplash() {
        if (finished) return;
        finished = true;
        if (animationFrame) cancelAnimationFrame(animationFrame);
        if (safetyTimer) clearTimeout(safetyTimer);
        splash.classList.add('hide');
        setTimeout(() => { if (splash.parentNode) splash.remove(); }, 900);
    }

    function animate(now) {
        if (finished) return;
        const elapsed = (now - startTime) / 1000;

        ctx.clearRect(0, 0, w, h);
        drawGrid();

        drawCandles(Math.min(1, Math.max(0, (elapsed - 0.5) / 3.1)));
        drawLine(Math.min(1, Math.max(0, (elapsed - 2) / 2.5)));

        if (Math.random() < 0.10 && bills.length < 17) {
            bills.push({
                x: Math.random() * w,
                y: -55,
                s: 0.55 + Math.random() * 0.65,
                speed: 45 + Math.random() * 85,
                a: (Math.random() - 0.5) * 0.6,
                spin: (Math.random() - 0.5) * 0.8
            });
        }

        for (let i = bills.length - 1; i >= 0; i--) {
            const b = bills[i];
            const delta = Math.min(0.05, Math.max(0, (now - (b.lastTime || now)) / 1000));
            b.lastTime = now;
            b.y += b.speed * delta;
            b.x += Math.sin(now / 650 + i) * 0.35;
            b.a += b.spin * delta;
            drawBill(b.x, b.y, b.s, b.a);
            if (b.y > h + 70) bills.splice(i, 1);
        }

        if (elapsed >= duration / 1000) {
            finishSplash();
            return;
        }

        animationFrame = requestAnimationFrame(animate);
    }

    safetyTimer = setTimeout(finishSplash, 9000);
    animationFrame = requestAnimationFrame(animate);
}

/* ============================================================
   INIT
============================================================ */

document.addEventListener('DOMContentLoaded', () => {
    setupMenu();
    setupTheme();
    setupPwa();
    setupSymbols();
    buildLibrary();
    setupChartInteractions();
    setupVoiceControls();
    setupDemoTrading();

    const runAnalysisBtn = $('runAnalysisButton');
    const announceAnalysisBtn = $('announceAnalysisButton');
    const runScanBtn = $('runScanButton');
    const announceScanBtn = $('announceScanButton');

    if (runAnalysisBtn) runAnalysisBtn.addEventListener('click', runAnalysis);
    if (announceAnalysisBtn) {
        announceAnalysisBtn.addEventListener('click', () => speakForecast(lastAnalysis));
    }
    if (runScanBtn) runScanBtn.addEventListener('click', runMarketScan);
    if (announceScanBtn) announceScanBtn.addEventListener('click', speakScanTop);

    loadLearningProgress();
    loadVoices();
    updateDashboard();

    showPage('home');
    startSplash();

    let resizeTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            if (lastAnalysis && $('analysis')?.classList.contains('active')) {
                drawChart(lastAnalysis);
            }
            if (trainingChartData && $('training')?.classList.contains('active')) {
                drawTrainingChart(trainingChartData);
            }
        }, 180);
    });
});