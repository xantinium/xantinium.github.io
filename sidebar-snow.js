(function () {
    'use strict';

    // легаси-шаблон + React-приложение (CSS-модули: the-sidebar-module_sidebar__<hash>)
    var HOST_SELECTOR = '.the-sidebar_sidebar, [class*="the-sidebar-module_sidebar__"]';
    var CANVAS_CLASS = 'sidebar-snow-canvas';

    function boot() {
        var host = document.querySelector(HOST_SELECTOR);
        if (!host) {
            return false;   // элемент ещё не отрендерен — попробуем позже
        }
        if (host.querySelector('.' + CANVAS_CLASS)) {
            return true;    // уже смонтировано
        }

        // в React-версии у контейнера может не быть контекста позиционирования
        if (window.getComputedStyle(host).position === 'static') {
            host.style.position = 'relative';
        }

        var canvas = document.createElement('canvas');
        canvas.className = CANVAS_CLASS;
        canvas.setAttribute('aria-hidden', 'true');
        canvas.style.cssText =
            'position:absolute;top:0;left:0;width:100%;height:100%;display:block;' +
            'pointer-events:none;z-index:0;';

        // canvas — нижний слой, всё содержимое сайдбара поднимаем над ним
        host.insertBefore(canvas, host.firstChild);
        for (var i = 0; i < host.children.length; i += 1) {
            var child = host.children[i];
            if (child === canvas) {
                continue;
            }
            if (window.getComputedStyle(child).position === 'static') {
                child.style.position = 'relative';
            }
            child.style.zIndex = '1';
        }

        var reducedMotion = window.matchMedia &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        var engine = createWebGLEngine(canvas) || createCanvas2DEngine(canvas);
        if (!engine) {
            canvas.remove();
            return true;    // ни WebGL, ни 2D — ретраи бессмысленны
        }

        var rafId = 0;
        var elapsed = 0;
        var lastTime = 0;
        var running = false;
        var resizeTimer = 0;

        function tick(now) {
            if (!lastTime) {
                lastTime = now;
            }
            elapsed += Math.min(now - lastTime, 100) / 1000;
            lastTime = now;
            engine.render(elapsed);
            rafId = window.requestAnimationFrame(tick);
        }

        function start() {
            if (running || reducedMotion) {
                return;
            }
            running = true;
            lastTime = 0;
            rafId = window.requestAnimationFrame(tick);
        }

        function stop() {
            running = false;
            window.cancelAnimationFrame(rafId);
            rafId = 0;
        }

        function relayout() {
            engine.resize();
            engine.render(elapsed);
        }

        function scheduleResize() {
            window.clearTimeout(resizeTimer);
            resizeTimer = window.setTimeout(relayout, 120);
        }

        relayout();
        if (!reducedMotion) {
            start();
        }

        if (window.ResizeObserver) {
            new window.ResizeObserver(scheduleResize).observe(host);
        } else {
            window.addEventListener('resize', scheduleResize);
        }

        document.addEventListener('visibilitychange', function () {
            if (document.hidden) {
                stop();
            } else {
                start();
            }
        });

        return true;
    }

    /* ---------- WebGL: анимация полностью на GPU ---------- */

    var VERTEX_SHADER = [
        'attribute vec2 a_seed;',    // базовые x/y, [0..1]
        'attribute vec2 a_motion;',  // скорость падения, амплитуда качания
        'attribute vec2 a_look;',    // размер в CSS px, прозрачность
        '',
        'uniform float u_time;',
        'uniform float u_dpr;',
        '',
        'varying float v_alpha;',
        '',
        'void main() {',
        '    float y = fract(a_seed.y + u_time * a_motion.x);',
        '    float sway = sin(u_time * (0.35 + a_seed.x * 0.75) + a_seed.y * 6.2831853);',
        '    float x = a_seed.x + sway * a_motion.y;',
        '',
        '    gl_Position = vec4(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);',
        '    gl_PointSize = a_look.x * u_dpr;',
        '    v_alpha = a_look.y;',
        '}'
    ].join('\n');

    var FRAGMENT_SHADER = [
        'precision mediump float;',
        '',
        'varying float v_alpha;',
        '',
        'void main() {',
        '    vec2 p = gl_PointCoord * 2.0 - 1.0;',
        '    float alpha = smoothstep(1.0, 0.2, length(p)) * v_alpha;',
        '    if (alpha < 0.01) {',
        '        discard;',
        '    }',
        '    gl_FragColor = vec4(vec3(alpha), alpha);',
        '}'
    ].join('\n');

    function countFor(width, height) {
        return Math.max(18, Math.min(Math.round(width * height / 4000), 400));
    }

    function createWebGLEngine(canvas) {
        var options = {
            alpha: true,
            antialias: false,
            depth: false,
            stencil: false,
            premultipliedAlpha: true,
            preserveDrawingBuffer: false,
            powerPreference: 'low-power'
        };

        var gl = canvas.getContext('webgl', options) ||
                 canvas.getContext('experimental-webgl', options);
        if (!gl) {
            return null;
        }

        function compile(type, source) {
            var shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                gl.deleteShader(shader);
                return null;
            }
            return shader;
        }

        var vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER);
        var fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
        if (!vs || !fs) {
            return null;
        }

        var program = gl.createProgram();
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            return null;
        }
        gl.useProgram(program);

        var STRIDE = 6;                 // 6 float на частицу
        var BYTES = STRIDE * 4;

        var aSeed = gl.getAttribLocation(program, 'a_seed');
        var aMotion = gl.getAttribLocation(program, 'a_motion');
        var aLook = gl.getAttribLocation(program, 'a_look');
        var uTime = gl.getUniformLocation(program, 'u_time');
        var uDpr = gl.getUniformLocation(program, 'u_dpr');

        var buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(aSeed);
        gl.vertexAttribPointer(aSeed, 2, gl.FLOAT, false, BYTES, 0);
        gl.enableVertexAttribArray(aMotion);
        gl.vertexAttribPointer(aMotion, 2, gl.FLOAT, false, BYTES, 8);
        gl.enableVertexAttribArray(aLook);
        gl.vertexAttribPointer(aLook, 2, gl.FLOAT, false, BYTES, 16);

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // premultiplied alpha
        gl.clearColor(0, 0, 0, 0);

        var width = 1;
        var height = 1;
        var count = 0;

        function buildData(n) {
            var data = new Float32Array(n * STRIDE);
            for (var i = 0; i < n; i += 1) {
                var o = i * STRIDE;
                data[o] = Math.random();                        // seed x
                data[o + 1] = Math.random();                    // seed y
                data[o + 2] = 0.03 + Math.random() * 0.055;     // падение: долей высоты/сек
                data[o + 3] = 0.006 + Math.random() * 0.022;    // амплитуда качания
                data[o + 4] = 2.0 + Math.random() * 3.0;        // размер, CSS px
                data[o + 5] = 0.35 + Math.random() * 0.55;      // прозрачность
            }
            return data;
        }

        function resize() {
            var rect = canvas.parentElement.getBoundingClientRect();
            width = Math.max(1, Math.round(rect.width));
            height = Math.max(1, Math.round(rect.height));

            var dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);

            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.uniform1f(uDpr, dpr);

            var next = countFor(width, height);
            if (next !== count) {
                count = next;
                gl.bufferData(gl.ARRAY_BUFFER, buildData(count), gl.STATIC_DRAW);
            }
        }

        function render(time) {
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.uniform1f(uTime, time);
            gl.drawArrays(gl.POINTS, 0, count);
        }

        return { resize: resize, render: render };
    }

    /* ---------- Fallback: Canvas 2D, если WebGL нет ---------- */

    function createCanvas2DEngine(canvas) {
        var ctx = canvas.getContext('2d');
        if (!ctx) {
            return null;
        }

        var flakes = [];
        var width = 1;
        var height = 1;
        var lastTime = -1;

        function spawn(spreadVertically) {
            return {
                x: Math.random() * width,
                y: spreadVertically ? Math.random() * height : -4,
                r: 1.0 + Math.random() * 2.0,
                v: 18 + Math.random() * 40,          // px/сек
                a: 0.35 + Math.random() * 0.55,
                p: Math.random() * Math.PI * 2,
                s: 0.4 + Math.random() * 1.0
            };
        }

        function resize() {
            var rect = canvas.parentElement.getBoundingClientRect();
            width = Math.max(1, Math.round(rect.width));
            height = Math.max(1, Math.round(rect.height));

            var dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            var n = countFor(width, height);
            flakes.length = 0;
            for (var i = 0; i < n; i += 1) {
                flakes.push(spawn(true));
            }
        }

        function render(time) {
            var dt = lastTime < 0 ? 0 : Math.min(time - lastTime, 0.1);
            lastTime = time;

            ctx.clearRect(0, 0, width, height);
            ctx.fillStyle = '#ffffff';

            for (var i = 0; i < flakes.length; i += 1) {
                var f = flakes[i];

                f.p += 1.8 * f.s * dt;
                f.y += f.v * dt;
                f.x += Math.sin(f.p) * 8 * dt;

                if (f.y - f.r > height) {
                    flakes[i] = spawn(false);
                    continue;
                }
                if (f.x < -4) {
                    f.x = width + 4;
                } else if (f.x > width + 4) {
                    f.x = -4;
                }

                ctx.globalAlpha = f.a;
                ctx.beginPath();
                ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalAlpha = 1;
        }

        return { resize: resize, render: render };
    }

    /* ---------- поиск сайдбара: 5 попыток с экспоненциальной задержкой ---------- */

    var RETRY_DELAYS = [500, 1000, 2000, 4000];

    function bootWithRetry(index) {
        if (boot() || index >= RETRY_DELAYS.length) {
            return;
        }
        window.setTimeout(function () {
            bootWithRetry(index + 1);
        }, RETRY_DELAYS[index]);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
            bootWithRetry(0);
        });
    } else {
        bootWithRetry(0);
    }
})();
