/**
 * Landing "Cloche": hero that lifts the cloche on scroll, live order demo, Chef assistant chat,
 * feature tilt cards and loss calculator. Depends on GSAP + ScrollTrigger (CDN); without them the
 * page stays static and readable (.sin-anim).
 *
 * All demo data is hardcoded sample data: nothing here reads user or database text.
 */
(function () {
    'use strict';

    const $ = (sel, raiz) => (raiz || document).querySelector(sel);
    const $$ = (sel, raiz) => Array.from((raiz || document).querySelectorAll(sel));
    const money = n => '$ ' + Math.round(n).toLocaleString('es-CO');
    const RM = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // ---------- Things that work without GSAP ----------
    const nav = $('#nav');
    const pintarNav = () => nav && nav.classList.toggle('solid', window.scrollY > 40);
    window.addEventListener('scroll', pintarNav, { passive: true });
    pintarNav();

    // Smooth anchors in JS: CSS scroll-behavior:smooth corrupts ScrollTrigger measurements.
    $$('a[href^="#"]').forEach(a =>
        a.addEventListener('click', e => {
            const id = a.getAttribute('href');
            const destino = id.length > 1 && document.querySelector(id);
            if (!destino) return;
            e.preventDefault();
            destino.scrollIntoView({ behavior: RM ? 'auto' : 'smooth' });
        })
    );

    const mods = ['Mesas', 'Cocina KDS', 'Menú QR', 'Inventario', 'Recetas y costeo', 'Caja', 'Facturación electrónica', 'Compras', 'Analítica', 'Sucursales', 'Eventos', 'Fidelización'];
    const marquee = $('#marquee');
    if (marquee) marquee.innerHTML = [...mods, ...mods].map(m => `<span>${m}</span><span>✦</span>`).join('');

    if (!window.gsap || !window.ScrollTrigger) {
        document.documentElement.classList.add('sin-anim');
        return;
    }
    const gsap = window.gsap;
    const ScrollTrigger = window.ScrollTrigger;
    gsap.registerPlugin(ScrollTrigger);
    if (document.fonts) document.fonts.ready.then(() => ScrollTrigger.refresh());

    const T = ms => (RM ? 60 : ms);
    const D = s => (RM ? 0.01 : s);

    // Wait that only advances while `estaVisible()` is true (and not paused). setTimeout instead of
    // requestAnimationFrame so it keeps a steady pace in throttled tabs.
    const esperaCon = estaVisible => ms =>
        new Promise(res => {
            let falta = T(ms);
            let antes = performance.now();
            (function tick() {
                const ahora = performance.now();
                if (estaVisible()) falta -= ahora - antes;
                antes = ahora;
                if (falta <= 0) res();
                else setTimeout(tick, 40);
            })();
        });
    const visibilidad = el => {
        const estado = { visible: false };
        if (el) new IntersectionObserver(([e]) => { estado.visible = e.isIntersecting; }).observe(el);
        return estado;
    };

    // ---------- Cursor trail (fine pointers only) ----------
    const cv = $('#trail');
    if (cv && !RM && window.matchMedia('(pointer:fine)').matches) {
        const ctx = cv.getContext('2d');
        const puntos = [];
        const ajustar = () => {
            cv.width = window.innerWidth * devicePixelRatio;
            cv.height = window.innerHeight * devicePixelRatio;
            ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
        };
        ajustar();
        window.addEventListener('resize', ajustar);
        window.addEventListener('pointermove', e => {
            puntos.push({ x: e.clientX, y: e.clientY, vida: 1 });
            if (puntos.length > 40) puntos.shift();
        });
        (function dibujar() {
            ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
            for (const p of puntos) {
                p.vida -= 0.035;
                if (p.vida <= 0) continue;
                ctx.beginPath();
                ctx.arc(p.x, p.y, 6 * p.vida, 0, Math.PI * 2);
                ctx.fillStyle = `rgba(255,90,54,${p.vida * 0.45})`;
                ctx.fill();
            }
            requestAnimationFrame(dibujar);
        })();
    }

    // ---------- HERO ----------
    function iniciarHero() {
        const sparkLine = $('#sparkLine');
        if (!sparkLine) return;
        const horas = [2, 3, 2.5, 4, 7, 12, 15, 11, 6, 5, 8, 13, 17, 19, 14, 9];
        const W = 400, H = 120, max = Math.max(...horas);
        const pts = horas.map((v, i) => [i * (W / (horas.length - 1)), H - 8 - (v / max) * (H - 20)]);
        const linea = 'M' + pts.map(p => p.join(' ')).join(' L');
        sparkLine.setAttribute('d', linea);
        $('#sparkArea').setAttribute('d', linea + ` L${W} ${H} L0 ${H} Z`);
        const largo = sparkLine.getTotalLength();
        sparkLine.style.strokeDasharray = largo;
        sparkLine.style.strokeDashoffset = largo;

        const K = { ventas: 4872300, pedidos: 138, margen: 41.6, mesas: 12 };
        const kEl = k => $(`[data-k="${k}"]`);
        const pintarKpis = p => {
            kEl('ventas').textContent = money(K.ventas * p);
            kEl('pedidos').textContent = Math.round(K.pedidos * p);
            kEl('margen').textContent = (K.margen * p).toFixed(1).replace('.', ',') + '%';
            kEl('mesas').textContent = Math.round(K.mesas * p) + '/18';
            sparkLine.style.strokeDashoffset = largo * (1 - p);
            $('#sparkArea').setAttribute('opacity', p);
        };

        const platos = [['Bandeja paisa', 32000], ['Ajiaco', 26000], ['Churrasco', 41000], ['Limonada de coco', 9000], ['Arepa con queso', 7000], ['Sancocho', 28000]];
        const feed = $('#feed');
        const agregarAlFeed = () => {
            const [n, p] = platos[Math.floor(Math.random() * platos.length)];
            const q = 1 + Math.floor(Math.random() * 3);
            const li = document.createElement('li');
            li.innerHTML = `<span>Mesa ${1 + Math.floor(Math.random() * 18)} · ${q}× ${n}</span><span>${money(p * q)}</span>`;
            feed.prepend(li);
            if (!RM) gsap.from(li, { x: -20, opacity: 0, duration: 0.4 });
            while (feed.children.length > 5) feed.lastChild.remove();
        };
        for (let i = 0; i < 5; i++) agregarAlFeed();
        const heroVis = visibilidad($('#hero'));
        setInterval(() => { if (heroVis.visible) agregarAlFeed(); }, 1900);

        gsap.set(['#dash', '#clocheWrap'], { xPercent: -50, yPercent: -50 });

        if (RM) {
            gsap.set('#clocheWrap, .hero-copy-1 > p, #scrollHint', { autoAlpha: 0 });
            gsap.set('#dash', { autoAlpha: 1 });
            pintarKpis(1);
            return;
        }

        // Idle "breathing" lives on an inner group so it never fights the scroll timeline over #lid.
        gsap.to('#lidIdle', { y: -3, duration: 1.4, ease: 'sine.inOut', yoyo: true, repeat: -1 });
        gsap.from('#clocheWrap', { y: 80, opacity: 0, duration: 1.2, ease: 'expo.out', delay: 0.2 });
        gsap.from('.hero-copy-1 > *', { y: 30, opacity: 0, duration: 1, stagger: 0.1, ease: 'expo.out' });

        // Strict phases so no two states overlap at any scroll position, forward or backward:
        // 0–.30 lid tilts open · .25–.50 lid leaves, plate collapses · .50–.80 dashboard grows while
        // its numbers count · .78–.95 second headline.
        const kp = { p: 0 };
        gsap.timeline({
            defaults: { ease: 'power2.inOut' },
            scrollTrigger: { trigger: '#hero', start: 'top top', end: '+=260%', scrub: 0.6, pin: true, invalidateOnRefresh: true }
        })
            .to('#scrollHint', { autoAlpha: 0, duration: 0.06 }, 0)
            .to('.hero-copy-1', { y: -60, autoAlpha: 0, duration: 0.22 }, 0)
            .to('#lid', { y: -16, rotation: -12, svgOrigin: '84 64', duration: 0.25 }, 0)
            .to('.steam', { opacity: 1, duration: 0.12 }, 0.08)
            .to('#lid', { y: -140, rotation: -28, opacity: 0, duration: 0.25, ease: 'power2.in' }, 0.25)
            .to('#clocheWrap', { y: () => -window.innerHeight * 0.9, ease: 'power2.in', duration: 0.25 }, 0.25)
            .to('.steam', { opacity: 0, duration: 0.12 }, 0.3)
            .to('#plate', { scaleX: 0, opacity: 0, svgOrigin: '48 72', duration: 0.2 }, 0.3)
            .fromTo('#dash', { scale: 0.3, autoAlpha: 0, y: 100, rotationX: 30, transformPerspective: 1200 },
                { scale: 1, autoAlpha: 1, y: 0, rotationX: 0, duration: 0.28, ease: 'power3.out' }, 0.5)
            .fromTo(kp, { p: 0 }, { p: 1, duration: 0.3, ease: 'power1.out', onUpdate: () => pintarKpis(kp.p) }, 0.52)
            .fromTo('.hero-copy-2', { y: 30, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.17 }, 0.78);
    }

    // ---------- LIVE DEMO ----------
    function iniciarDemo() {
        const stage = $('#stage');
        if (!stage) return;
        const MENU = [
            { n: 'Bandeja paisa', p: 32000, ins: { Carne: 9, Frijol: 7, Arroz: 6 } },
            { n: 'Ajiaco', p: 26000, ins: { Pollo: 8, Papa: 9 } },
            { n: 'Churrasco', p: 41000, ins: { Carne: 13, Papa: 6 } },
            { n: 'Limonada de coco', p: 9000, ins: { 'Limón': 11, Coco: 8 } },
            { n: 'Arepa con queso', p: 7000, ins: { 'Maíz': 7, Queso: 6 } }
        ];
        const STOCK = { Carne: 82, Pollo: 74, Papa: 90, Arroz: 88, Frijol: 70, 'Limón': 46, Coco: 64, 'Maíz': 78, Queso: 60 };
        const BAJO = 25;

        $('#menu').innerHTML = MENU.map((m, i) => `<div class="mi" data-i="${i}"><span><b>${m.n}</b><br>${money(m.p)}</span><span class="plus">+</span></div>`).join('');
        $('#stock').innerHTML = Object.keys(STOCK).map(k => `<div class="stock-row" data-s="${k}"><div class="sr-h"><span>${k}</span><span class="pct"></span></div><div class="track"><i></i></div></div>`).join('');
        const pintarStock = () => {
            for (const [k, v] of Object.entries(STOCK)) {
                const fila = $(`[data-s="${k}"]`);
                $('i', fila).style.width = v + '%';
                $('.pct', fila).textContent = Math.max(0, Math.round(v)) + '%';
                fila.classList.toggle('low', v < BAJO);
            }
        };
        pintarStock();

        let pausado = false;
        // IntersectionObserver, not ScrollTrigger: the stage changes height while the demo runs.
        const vis = visibilidad(stage);
        const wait = esperaCon(() => vis.visible && !pausado);

        const leyenda = texto => {
            const c = $('#caption');
            if (RM) { c.textContent = texto; return; }
            gsap.to(c, { autoAlpha: 0, y: -6, duration: 0.15, onComplete: () => {
                c.textContent = texto;
                gsap.fromTo(c, { autoAlpha: 0, y: 6 }, { autoAlpha: 1, y: 0, duration: 0.25 });
            } });
        };
        const activar = k => $$('.station', stage).forEach(s => s.classList.toggle('active', s.dataset.st === k));
        const rel = el => {
            const a = el.getBoundingClientRect(), b = stage.getBoundingClientRect();
            return { x: a.left - b.left, y: a.top - b.top, w: a.width, h: a.height };
        };
        const volar = async (desde, hasta, texto) => {
            const t = document.createElement('div');
            t.className = 'ticket-fly';
            t.textContent = texto;
            stage.appendChild(t);
            const f = rel(desde), d = rel(hasta);
            gsap.set(t, { x: f.x + f.w / 2 - t.offsetWidth / 2, y: f.y + f.h / 2 - t.offsetHeight / 2, scale: 0.6, opacity: 0 });
            await gsap.timeline()
                .to(t, { scale: 1, opacity: 1, duration: D(0.25) })
                .to(t, { x: d.x + d.w / 2 - t.offsetWidth / 2, duration: D(0.9), ease: 'power2.inOut' })
                .to(t, { y: d.y + 20, duration: D(0.9), ease: 'back.in(1.6)' }, '<')
                .to(t, { scale: 0.4, opacity: 0, duration: D(0.2) });
            t.remove();
        };
        const contar = (el, desde, hasta, dur) => {
            const o = { v: desde };
            return gsap.to(o, { v: hasta, duration: D(dur), ease: 'power2.out', onUpdate: () => { el.textContent = money(o.v); } });
        };

        let num = 41, ventasDia = 0, pedidosDia = 0;
        async function unPedido() {
            num++;
            const mesa = 1 + Math.floor(Math.random() * 18);
            const elegidos = [...MENU].sort(() => Math.random() - 0.5).slice(0, 2 + Math.floor(Math.random() * 2))
                .map(m => ({ ...m, q: 1 + Math.floor(Math.random() * 2) }));
            const total = elegidos.reduce((s, m) => s + m.p * m.q, 0);

            // 1. QR menu
            activar('qr');
            $('#mesaLbl').textContent = 'Mesa ' + mesa;
            leyenda(`Un cliente de la mesa ${mesa} escanea el QR y pide desde su celular`);
            let n = 0, sub = 0;
            $('#cartN').textContent = '0 productos';
            $('#cartT').textContent = money(0);
            for (const m of elegidos) {
                const el = $(`.mi[data-i="${MENU.findIndex(x => x.n === m.n)}"]`);
                for (let i = 0; i < m.q; i++) {
                    el.classList.add('tap');
                    await wait(260);
                    el.classList.remove('tap');
                    n++; sub += m.p;
                    $('#cartN').textContent = n + (n === 1 ? ' producto' : ' productos');
                    $('#cartT').textContent = money(sub);
                    await wait(240);
                }
            }
            const enviar = $('#sendBtn');
            enviar.classList.add('go');
            await wait(500);

            // 2. Kitchen
            const kds = $('#kds');
            await volar(enviar, kds, `Pedido #${num}`);
            enviar.classList.remove('go');
            activar('kds');
            leyenda('La cocina lo recibe al instante, sin comandas de papel');
            const kt = document.createElement('div');
            kt.className = 'kt';
            kt.innerHTML = `<div class="kt-h"><span>#${num} · Mesa ${mesa}</span><span class="st">En preparación</span></div>` +
                elegidos.map(m => `<div>${m.q}× ${m.n}</div>`).join('') + '<div class="bar"><i></i></div>';
            kds.prepend(kt);
            if (!RM) gsap.from(kt, { y: -20, opacity: 0, duration: 0.4 });
            while (kds.children.length > 3) kds.lastChild.remove();
            gsap.to($('.bar i', kt), { width: '100%', duration: D(2.4), ease: 'none' });
            await wait(2500);
            kt.classList.add('listo');
            $('.st', kt).textContent = 'Listo ✓';
            leyenda(`¡Listo! El mesero ve que el pedido #${num} salió de cocina`);
            await wait(1100);

            // 3. Cashier
            const inv = $('#invoice');
            await volar(kt, inv, `Cuenta mesa ${mesa}`);
            activar('caja');
            leyenda('Caja cobra en un clic: factura POS o electrónica DIAN');
            inv.innerHTML = `<div class="inv-h"><span>Factura FE-${1200 + num}</span><span>Mesa ${mesa}</span></div>` +
                elegidos.map(m => `<div class="inv-line" style="opacity:0"><span>${m.q}× ${m.n}</span><span>${money(m.p * m.q)}</span></div>`).join('') +
                '<div class="inv-total"><span>Total</span><span id="invT">$ 0</span></div><div class="stamp">Pagado</div>';
            for (const l of $$('.inv-line', inv)) {
                gsap.to(l, { opacity: 1, duration: D(0.3) });
                await wait(280);
            }
            await contar($('#invT'), 0, total, 0.8);
            gsap.to($('.stamp', inv), { scale: 1, opacity: 1, duration: D(0.35), ease: 'back.out(3)' });
            ventasDia += total;
            pedidosDia++;
            contar($('#ventasDia'), ventasDia - total, ventasDia, 1);
            $('#pedidosDia').textContent = pedidosDia;
            await wait(1200);

            // 4. Inventory
            activar('inv');
            leyenda('El inventario se descuenta solo, según la receta de cada plato');
            for (const m of elegidos) for (const [k, v] of Object.entries(m.ins)) STOCK[k] = Math.max(3, STOCK[k] - v * m.q * 0.6);
            pintarStock();
            await wait(1100);
            const bajos = Object.keys(STOCK).filter(k => STOCK[k] < BAJO);
            const aviso = $('#alert');
            if (bajos.length) {
                aviso.textContent = `⚠ Stock bajo: ${bajos.join(', ')}. Sugerimos una orden de compra.`;
                gsap.to(aviso, { opacity: 1, duration: D(0.3) });
                leyenda(`Te avisa antes de que se acabe: ${bajos.join(', ')}`);
                await wait(2000);
                bajos.forEach(k => { STOCK[k] = 85 + Math.random() * 10; });
                leyenda('Llega la compra del proveedor y el stock se repone');
                gsap.to(aviso, { opacity: 0, duration: D(0.3) });
                pintarStock();
                await wait(1300);
            } else {
                await wait(800);
            }
            activar(null);
        }

        $('#demoToggle').addEventListener('click', e => {
            pausado = !pausado;
            e.currentTarget.textContent = pausado ? 'Reanudar' : 'Pausar';
        });
        (async () => {
            for (;;) {
                await unPedido();
                await wait(900);
            }
        })();
    }

    // ---------- CHEF assistant: scripted conversation ----------
    function iniciarChef() {
        const chatBody = $('#chatBody');
        if (!chatBody) return;
        const campo = $('#chatField'), entrada = $('#chatIn'), mic = $('#micBtn');
        const PLACEHOLDER = 'Escribe o mantén el micrófono…';
        $('#wave').innerHTML = '<i></i>'.repeat(26);
        const vis = visibilidad($('.chat'));
        const wait = esperaCon(() => vis.visible);

        const chip = k => $$('.chip').forEach(c => c.classList.toggle('on', c.dataset.c === k));
        const mensaje = (clase, html) => {
            const m = document.createElement('div');
            m.className = 'msg ' + clase;
            m.innerHTML = html;
            chatBody.appendChild(m);
            if (!RM) gsap.from(m, { y: 14, opacity: 0, scale: 0.96, transformOrigin: clase === 'u' ? 'right bottom' : 'left bottom', duration: 0.35, ease: 'back.out(2)' });
            while (chatBody.children.length > 5) chatBody.firstChild.remove();
            return m;
        };
        const escribir = async texto => {
            campo.classList.add('typing-now');
            campo.textContent = '';
            for (const ch of texto) {
                campo.textContent += ch;
                await wait(32);
            }
            await wait(350);
            campo.classList.remove('typing-now');
            campo.textContent = PLACEHOLDER;
        };
        const hablar = async ms => {
            entrada.classList.add('recording');
            mic.classList.add('rec');
            const onda = RM ? null : gsap.to($$('#wave i'), { height: () => 20 + Math.random() * 80 + '%', duration: 0.18, stagger: { each: 0.02, repeat: -1, yoyo: true }, ease: 'sine.inOut' });
            await wait(ms);
            if (onda) onda.kill();
            entrada.classList.remove('recording');
            mic.classList.remove('rec');
        };
        const pensar = async (ms = 1100) => {
            const t = mensaje('a', '<span class="typing"><i></i><i></i><i></i></span>');
            await wait(ms);
            t.remove();
        };

        // Each scene mirrors a real Chef tool (ventas_hoy, agregar_items, mesas_libres,
        // finanzas_periodo, consultar_menu) and only shows fields those tools return.
        const ESCENAS = [
            async () => {
                chip('voz'); await hablar(1800); chip('ventas');
                mensaje('u', '<span class="mic">🎙 Nota de voz · 0:03</span>¿Cuánto llevamos vendido hoy?');
                await pensar();
                mensaje('a', '¡Buen día! Así vas hoy:<div class="data"><div><small>Vendido</small><strong class="c">$ 3.140.600</strong></div><div><small>Ventas</small><strong>89</strong></div></div>');
            },
            async () => {
                chip('pedido'); await escribir('Agrega dos limonadas de coco a la mesa 7');
                mensaje('u', 'Agrega dos limonadas de coco a la mesa 7');
                await pensar();
                const m = mensaje('a', 'Voy a agregar <b>2× Limonada de coco</b> ($ 18.000) a la <b>mesa 7</b>. ¿Confirmas?<div class="confirm"><span class="si">Confirmar</span><span class="no">Cancelar</span></div>');
                await wait(1500);
                const si = $('.si', m);
                si.classList.add('press');
                await wait(250);
                $('.confirm', m).innerHTML = '<span class="si ok">✓ Confirmado</span>';
                await pensar(700);
                mensaje('a', 'Listo. La mesa 7 ya tiene las 2 limonadas y la cocina las está preparando.');
            },
            async () => {
                chip('mesas'); await escribir('¿Qué mesas tengo libres?');
                mensaje('u', '¿Qué mesas tengo libres?');
                await pensar();
                mensaje('a', 'Tienes <b>6 mesas libres</b>: 2, 5, 9, 11, 14 y 16.');
            },
            async () => {
                chip('finanzas'); await hablar(1500);
                mensaje('u', '<span class="mic">🎙 Nota de voz · 0:02</span>¿Cómo nos fue este mes?');
                await pensar(1300);
                mensaje('a', 'Este mes vas así:<div class="data"><div><small>Ingresos</small><strong>$ 48.200.000</strong></div><div><small>Gastos</small><strong>$ 29.700.000</strong></div><div><small>Utilidad</small><strong class="c">$ 18.500.000</strong></div><div><small>vs. mes anterior</small><strong>+9%</strong></div></div>');
            },
            async () => {
                chip('menu'); await escribir('¿Cuánto vale el churrasco?');
                mensaje('u', '¿Cuánto vale el churrasco?');
                await pensar(800);
                mensaje('a', 'El <b>Churrasco</b> está en <b>$ 41.000</b> y está disponible.');
            }
        ];
        (async () => {
            for (let i = 0; ; i = (i + 1) % ESCENAS.length) {
                await ESCENAS[i]();
                await wait(2200);
            }
        })();
    }

    // ---------- Feature cards: 3D tilt + glare ----------
    function iniciarTilt() {
        if (RM || !window.matchMedia('(pointer:fine)').matches) return;
        $$('.feat').forEach(card => {
            card.addEventListener('pointermove', e => {
                const r = card.getBoundingClientRect();
                const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
                card.style.setProperty('--mx', px * 100 + '%');
                card.style.setProperty('--my', py * 100 + '%');
                card.style.transform = `rotateY(${(px - 0.5) * 14}deg) rotateX(${(0.5 - py) * 14}deg)`;
            });
            card.addEventListener('pointerleave', () => { card.style.transform = ''; });
        });
    }

    // ---------- Loss calculator ----------
    function iniciarCalculadora() {
        const bars = $('#bars');
        if (!bars) return;
        bars.innerHTML = '<i></i>'.repeat(12);
        const anual = { v: 0 };
        const calcular = () => {
            const ventas = +$('#vIn').value, pct = +$('#pIn').value;
            $('#vLbl').textContent = money(ventas);
            $('#pLbl').textContent = pct + '%';
            const mes = (ventas * pct) / 100;
            $('#lossM').textContent = money(mes);
            gsap.to(anual, { v: mes * 12, duration: D(0.6), ease: 'power2.out', onUpdate: () => { $('#lossY').textContent = money(anual.v); } });
            // Cumulative loss month by month, scaled against the slider maximum.
            const maximo = 200000000 * 0.15 * 12;
            $$('i', bars).forEach((b, i) =>
                gsap.to(b, { height: Math.max(3, ((mes * (i + 1)) / maximo) * 100) + '%', duration: D(0.6), delay: RM ? 0 : i * 0.03, ease: 'power3.out' })
            );
        };
        $('#vIn').addEventListener('input', calcular);
        $('#pIn').addEventListener('input', calcular);
        ScrollTrigger.create({ trigger: '#calculadora', start: 'top 70%', once: true, onEnter: calcular });
    }

    // ---------- Reveals and final CTA ----------
    function iniciarRevelados() {
        if (RM) return;
        ScrollTrigger.batch('.reveal', {
            start: 'top 88%',
            onEnter: els => gsap.fromTo(els, { y: 50, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.9, stagger: 0.1, ease: 'expo.out', overwrite: true })
        });
        gsap.fromTo('#ctaLid', { y: -60, rotation: -18, svgOrigin: '84 64', opacity: 0 }, {
            y: 0, rotation: 0, opacity: 1, ease: 'bounce.out', duration: 1.2,
            scrollTrigger: { trigger: '#cta', start: 'top 70%', toggleActions: 'play none none reverse' }
        });
    }

    iniciarHero();
    iniciarDemo();
    iniciarChef();
    iniciarTilt();
    iniciarCalculadora();
    iniciarRevelados();
})();
