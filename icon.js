/* ============================================================
   TRADING YANG 7 PRO — icon.js
   Рисует иконку приложения на canvas (как в Python-версии):
   чёрный скруглённый квадрат, серая рамка, белые TY,
   прозрачные углы. Ставит favicon, apple-touch-icon и логотип.
============================================================ */

(function () {
    'use strict';

    function drawTyIcon(size) {
        var ss = size <= 256 ? 3 : 2;
        var W = size * ss;

        var bg = [11, 11, 11, 255];
        var border = [205, 205, 205, 255];
        var white = [240, 240, 240, 255];
        var transparent = [0, 0, 0, 0];

        var buf = new Uint8ClampedArray(W * W * 4);

        function sdfRoundRect(px, py, cx, cy, hw, hh, r) {
            var qx = Math.abs(px - cx) - hw + r;
            var qy = Math.abs(py - cy) - hh + r;
            return Math.min(Math.max(qx, qy), 0.0)
                + Math.hypot(Math.max(qx, 0.0), Math.max(qy, 0.0)) - r;
        }

        function segDist(px, py, x1, y1, x2, y2) {
            var vx = x2 - x1;
            var vy = y2 - y1;
            var wx = px - x1;
            var wy = py - y1;

            var c1 = vx * wx + vy * wy;
            if (c1 <= 0) return Math.hypot(px - x1, py - y1);

            var c2 = vx * vx + vy * vy;
            if (c2 <= c1) return Math.hypot(px - x2, py - y2);

            var b = c1 / c2;
            var bx = x1 + b * vx;
            var by = y1 + b * vy;
            return Math.hypot(px - bx, py - by);
        }

        var cx = 0.5;
        var cy = 0.5;
        var hw = 0.458;
        var hh = 0.458;
        var rad = 0.205;
        var thickness = 0.034;
        var t = 0.052;

        for (var y = 0; y < W; y++) {
            for (var x = 0; x < W; x++) {
                var u = (x + 0.5) / W;
                var v = (y + 0.5) / W;

                var dOuter = sdfRoundRect(u, v, cx, cy, hw, hh, rad);

                var r;

                if (dOuter > 0.0) {
                    r = transparent;
                } else {
                    r = bg;

                    var dInner = sdfRoundRect(
                        u, v, cx, cy,
                        hw - thickness, hh - thickness,
                        Math.max(0.02, rad - thickness)
                    );

                    if (dInner >= 0) r = border;

                    if (segDist(u, v, 0.245, 0.365, 0.505, 0.365) <= t) r = white;
                    if (segDist(u, v, 0.375, 0.365, 0.375, 0.655) <= t) r = white;

                    if (segDist(u, v, 0.535, 0.365, 0.640, 0.515) <= t) r = white;
                    if (segDist(u, v, 0.745, 0.365, 0.640, 0.515) <= t) r = white;
                    if (segDist(u, v, 0.640, 0.515, 0.640, 0.655) <= t) r = white;
                }

                var idx = (y * W + x) * 4;
                buf[idx] = r[0];
                buf[idx + 1] = r[1];
                buf[idx + 2] = r[2];
                buf[idx + 3] = r[3];
            }
        }

        var out = new Uint8ClampedArray(size * size * 4);

        for (var yy = 0; yy < size; yy++) {
            for (var xx = 0; xx < size; xx++) {
                var rs = 0, gs = 0, bs = 0, al = 0;

                for (var dy = 0; dy < ss; dy++) {
                    for (var dx = 0; dx < ss; dx++) {
                        var i2 = ((yy * ss + dy) * W + (xx * ss + dx)) * 4;
                        rs += buf[i2];
                        gs += buf[i2 + 1];
                        bs += buf[i2 + 2];
                        al += buf[i2 + 3];
                    }
                }

                var n = ss * ss;
                var o = (yy * size + xx) * 4;
                out[o] = rs / n;
                out[o + 1] = gs / n;
                out[o + 2] = bs / n;
                out[o + 3] = al / n;
            }
        }

        var canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;

        var ctx = canvas.getContext('2d');
        if (!ctx) return null;

        var imageData = ctx.createImageData(size, size);
        imageData.data.set(out);
        ctx.putImageData(imageData, 0, 0);

        return canvas;
    }

    function toDataURL(size) {
        var canvas = drawTyIcon(size);
        return canvas ? canvas.toDataURL('image/png') : null;
    }

    function setLink(rel, href) {
        if (!href) return;

        var link = document.querySelector('link[rel="' + rel + '"]');

        if (!link) {
            link = document.createElement('link');
            link.rel = rel;
            document.head.appendChild(link);
        }

        link.type = 'image/png';
        link.href = href;
    }

    function applyBrandIcons(dataUrl) {
        if (!dataUrl) return;

        var marks = document.querySelectorAll('.brand-mark');

        for (var i = 0; i < marks.length; i++) {
            var el = marks[i];
            el.textContent = '';
            el.style.backgroundImage = 'url("' + dataUrl + '")';
            el.style.backgroundSize = 'cover';
            el.style.backgroundPosition = 'center';
            el.style.backgroundRepeat = 'no-repeat';
            el.style.border = 'none';
            el.style.borderRadius = '10px';
            el.style.padding = '0';
            el.style.color = 'transparent';
            el.style.textIndent = '-9999px';
        }
    }

    function downloadPng(dataUrl, filename) {
        if (!dataUrl) return;

        var a = document.createElement('a');
        a.href = dataUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
    }

    function init() {
        if (typeof document === 'undefined') return;

        var d192 = toDataURL(192);
        var d512 = toDataURL(512);

        if (d192) {
            setLink('icon', d192);
            setLink('apple-touch-icon', d192);
        }

        applyBrandIcons(d192 || d512);

        window.TY_ICON = {
            icon192: d192,
            icon512: d512,
            download: function () {
                downloadPng(d512, 'icon-512.png');
                setTimeout(function () {
                    downloadPng(d192, 'icon-192.png');
                }, 300);
            }
        };

        if (new URLSearchParams(location.search).has('download-icons')) {
            setTimeout(function () {
                downloadPng(d512, 'icon-512.png');
            }, 400);

            setTimeout(function () {
                downloadPng(d192, 'icon-192.png');
            }, 900);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();