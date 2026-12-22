/* global icon */
// Tagline's shared controls. The page code keeps using ordinary <select>, <input type="date"> and so on:
// each one stays in the page (hidden) as the source of truth, and a designed control is drawn beside it.
// Picking something in the designed control sets the real one and fires its usual input/change events,
// so nothing in app.js needs to know these exist. Everything here is keyboard friendly and labelled.
const UI = (() => {
  const q = (s, r = document) => r.querySelector(s);
  const qa = (s, r = document) => [...r.querySelectorAll(s)];
  const h = (html) => {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  };
  const text = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  let uid = 0;

  /* ---------- popovers ---------- */
  // One popover at a time (menus, lists, calendar, colours). Esc or a click outside closes it.
  let pop = null;
  function openPop(anchor, el, { align = 'start', match = false, onClose, onKey } = {}) {
    closePop();
    el.classList.add('pop');
    document.body.append(el);
    const place = () => {
      const a = anchor.getBoundingClientRect();
      if (match) el.style.minWidth = `${a.width}px`;
      const w = el.offsetWidth, ht = el.offsetHeight;
      const below = innerHeight - a.bottom - 14, above = a.top - 14;
      const up = ht > below && above > below;
      el.style.maxHeight = `${Math.max(120, up ? above : below)}px`;
      const oh = Math.min(ht, up ? above : below);
      el.style.top = `${up ? a.top - 6 - oh : a.bottom + 6}px`;
      el.style.left = `${clamp(align === 'end' ? a.right - w : a.left, 10, innerWidth - w - 10)}px`;
      el.style.transformOrigin = `${align === 'end' ? 'right' : 'left'} ${up ? 'bottom' : 'top'}`;
    };
    place();
    const outside = (e) => !el.contains(e.target) && !anchor.contains(e.target) && closePop();
    const key = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePop(true);
      } else onKey?.(e);
    };
    const scroll = (e) => !el.contains(e.target) && closePop();
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('scroll', scroll, true);
    addEventListener('resize', closePop0);
    anchor.dataset.open = '';
    if (anchor.hasAttribute('aria-expanded')) anchor.setAttribute('aria-expanded', 'true');
    pop = {
      el, anchor,
      close(refocus) {
        pop = null;
        document.removeEventListener('pointerdown', outside, true);
        document.removeEventListener('keydown', key, true);
        document.removeEventListener('scroll', scroll, true);
        removeEventListener('resize', closePop0);
        el.remove();
        delete anchor.dataset.open;
        if (anchor.hasAttribute('aria-expanded')) anchor.setAttribute('aria-expanded', 'false');
        if (refocus) anchor.focus();
        onClose?.();
      },
    };
    return place;
  }
  const closePop = (refocus) => pop?.close(refocus === true);
  const closePop0 = () => closePop();

  // A menu of actions under a button: [{ label, icon, run, danger }] or '-' for a line.
  function menu(btn, actions, { align = 'end' } = {}) {
    if (pop?.anchor === btn) return closePop(true);
    const el = h('<div class="menu" role="menu"></div>');
    actions.forEach((a) => {
      if (a === '-') return el.append(h('<div class="menu__sep" role="separator"></div>'));
      const b = h(`<button type="button" class="menu__item ${a.danger ? 'danger' : ''}" role="menuitem">${a.icon ? icon(a.icon) : ''}<span>${text(a.label)}</span></button>`);
      if (a.id) b.dataset.a = a.id;
      b.onclick = () => {
        closePop(true);
        a.run();
      };
      b.onpointermove = () => document.activeElement !== b && b.focus({ preventScroll: true });
      el.append(b);
    });
    btn.setAttribute('aria-haspopup', 'menu');
    openPop(btn, el, {
      align,
      onKey: (e) => {
        if (e.key === 'Tab') return closePop(true);
        moveFocus(e, qa('.menu__item', el), 'v');
      },
    });
    q('.menu__item', el)?.focus({ preventScroll: true });
  }

  // Arrow keys, Home and End move focus along a set of controls. dir: 'v' up/down, 'h' left/right.
  function moveFocus(e, items, dir) {
    const [prev, next] = dir === 'v' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    if (![prev, next, 'Home', 'End'].includes(e.key) || !items.length) return false;
    e.preventDefault();
    const at = items.indexOf(document.activeElement);
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : at < 0 ? 0 : (at + (e.key === next ? 1 : -1) + items.length) % items.length;
    items[to].focus();
    return true;
  }

  /* ---------- labels for screen readers ---------- */
  // The words of the label around (or pointing at) a control, without its counters, fees and hints.
  function labelOf(el) {
    if (el.getAttribute('aria-label')) return el.getAttribute('aria-label');
    const l = el.closest('label') || (el.id && q(`label[for="${CSS.escape(el.id)}"]`));
    if (l) {
      const c = l.cloneNode(true);
      qa('input, select, textarea, button, .counter, .native, .dt, .input', c).forEach((x) => x.remove());
      const t = c.textContent.replace(/\s+/g, ' ').replace(/\*/g, '').trim();
      if (t) return t;
    }
    return el.title || el.placeholder || '';
  }

  /* ---------- select ---------- */
  function select(sel) {
    sel.classList.add('native');
    sel.tabIndex = -1;
    sel.setAttribute('aria-hidden', 'true');
    const id = `ui-list-${++uid}`;
    const b = h(`<button type="button" class="input select" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-controls="${id}"><span class="select__value"></span>${icon('down', 15)}</button>`);
    const name = labelOf(sel);
    if (name) b.setAttribute('aria-label', name);
    if (sel.title) (b.title = sel.title), sel.removeAttribute('title');
    sel.after(b);
    const sync = () => {
      const o = sel.selectedOptions[0];
      const t = o?.textContent.trim() || '—';
      if (b.firstElementChild.textContent !== t) b.firstElementChild.textContent = t;
      b.classList.toggle('is-empty', !sel.value && /^(—|)$/.test(t));
      b.disabled = sel.disabled;
      b.hidden = sel.hidden;
    };
    sync();
    // Changes made by code (select.value = 'x', new options, disabled) show up too.
    const proto = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    Object.defineProperty(sel, 'value', { configurable: true, get: () => proto.get.call(sel), set: (v) => (proto.set.call(sel, v), sync()) });
    new MutationObserver(sync).observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'selected'] });
    sel.addEventListener('change', sync);
    sel.addEventListener('focus', () => b.focus());

    let at = -1;
    let typed = '', typedAt = 0;
    const choose = (n) => {
      const o = sel.options[n];
      if (!o || o.disabled) return;
      const changed = sel.selectedIndex !== n;
      closePop(true);
      if (!changed) return;
      sel.selectedIndex = n;
      sync();
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const show = () => {
      const list = h(`<div class="menu" role="listbox" id="${id}"></div>`);
      const rows = [...sel.options].map((o, n) => {
        const r = h(`<div class="menu__item" role="option" id="${id}-${n}" aria-selected="${o.selected}" ${o.disabled ? 'aria-disabled="true"' : ''}><span>${text(o.textContent.trim())}</span>${o.selected ? icon('check', 16, 2.5) : ''}</div>`);
        r.onpointermove = () => !o.disabled && mark(n, false);
        r.onclick = () => choose(n);
        list.append(r);
        return r;
      });
      const mark = (n, scroll = true) => {
        rows[at]?.classList.remove('is-at');
        at = n;
        rows[at]?.classList.add('is-at');
        b.setAttribute('aria-activedescendant', `${id}-${at}`);
        if (scroll) rows[at]?.scrollIntoView({ block: 'nearest' });
      };
      const step = (from, d) => {
        for (let n = from; n >= 0 && n < rows.length; n += d) if (!sel.options[n].disabled) return n;
        return at;
      };
      openPop(b, list, {
        match: true,
        onClose: () => b.removeAttribute('aria-activedescendant'),
        onKey: (e) => {
          if (e.key === 'ArrowDown') mark(step(at + 1, 1));
          else if (e.key === 'ArrowUp') mark(step(at - 1, -1));
          else if (e.key === 'Home') mark(step(0, 1));
          else if (e.key === 'End') mark(step(rows.length - 1, -1));
          else if (e.key === 'Enter' || (e.key === ' ' && Date.now() - typedAt > 700)) choose(at);
          else if (e.key === 'Tab') return closePop(true);
          else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
            typed = Date.now() - typedAt > 700 ? e.key : typed + e.key;
            typedAt = Date.now();
            const hit = [...sel.options].findIndex((o) => !o.disabled && o.textContent.trim().toLowerCase().startsWith(typed.toLowerCase()));
            if (hit >= 0) mark(hit);
          } else return;
          e.preventDefault();
          e.stopPropagation();
        },
      });
      mark(Math.max(0, sel.selectedIndex));
    };
    b.onclick = () => (pop?.anchor === b ? closePop(true) : show());
    b.onkeydown = (e) => {
      if (!pop && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) (e.preventDefault(), show());
    };
  }

  /* ---------- date and time ---------- */
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const day = (s) => new Date(`${s}T12:00:00`);
  const addDays = (s, n) => {
    const d = day(s);
    d.setDate(d.getDate() + n);
    return ymd(d);
  };
  const addMonths = (s, n) => {
    const d = day(s), want = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
    d.setDate(Math.min(want, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    return ymd(d);
  };
  const longDay = (s) => day(s).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  function calendar(btn, value, onPick) {
    const today = ymd(new Date());
    let cur = value || today;
    const el = h('<div class="cal" role="dialog" aria-label="Choose a date"></div>');
    const draw = (focus) => {
      const first = day(`${cur.slice(0, 7)}-01`);
      const start = addDays(ymd(first), -((first.getDay() + 6) % 7));
      el.innerHTML = `<div class="cal__head"><button type="button" class="btn ghost icon-btn small" data-m="-1" aria-label="Previous month">${icon('left', 18)}</button><span aria-live="polite">${first.toLocaleDateString('en-NZ', { month: 'long', year: 'numeric' })}</span><button type="button" class="btn ghost icon-btn small" data-m="1" aria-label="Next month">${icon('right', 18)}</button></div>
        <div class="cal__grid" aria-hidden="true">${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => `<span class="cal__dow">${d}</span>`).join('')}</div>
        <div class="cal__grid" role="grid">${Array.from({ length: 42 }, (_, i) => addDays(start, i))
          .map((d) => `<button type="button" role="gridcell" class="cal__day" data-d="${d}" tabindex="${d === cur ? 0 : -1}" aria-selected="${d === value}" aria-label="${longDay(d)}" ${d === today ? 'data-today' : ''} ${d.slice(0, 7) !== cur.slice(0, 7) ? 'data-out' : ''} ${d < today ? 'disabled' : ''}>${+d.slice(8)}</button>`)
          .join('')}</div>`;
      qa('[data-m]', el).forEach((b) => (b.onclick = () => ((cur = addMonths(cur, +b.dataset.m)), draw(), q(`[data-m="${b.dataset.m}"]`, el).focus())));
      qa('[data-d]', el).forEach((b) => (b.onclick = () => (closePop(true), onPick(b.dataset.d))));
      if (focus) q('.cal__day[tabindex="0"]', el)?.focus();
    };
    draw();
    openPop(btn, el, {
      onKey: (e) => {
        if (!e.target.closest?.('.cal__day')) return;
        const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
        const next = by ? addDays(cur, by) : e.key === 'PageUp' ? addMonths(cur, -1) : e.key === 'PageDown' ? addMonths(cur, 1) : null;
        if (!next) return;
        e.preventDefault();
        if (next < today) return;
        cur = next;
        draw(true);
      },
    });
    q('.cal__day[tabindex="0"]', el)?.focus();
  }
  // "8:30 pm", "8pm", "20:30", "830pm" → "20:30"; anything else → ''.
  function readTime(s) {
    const m = String(s).trim().toLowerCase().match(/^(\d{1,2})(?:[:.]?(\d{2}))?\s*(a|p)?\.?m?\.?$/);
    if (!m) return '';
    let hr = +m[1];
    const mi = +(m[2] || 0);
    if (m[3] && (hr < 1 || hr > 12)) return '';
    if (m[3]) hr = (hr % 12) + (m[3] === 'p' ? 12 : 0);
    return hr < 24 && mi < 60 ? `${pad(hr)}:${pad(mi)}` : '';
  }
  const showTime = (t) => {
    if (!t) return '';
    const [hr, mi] = t.split(':').map(Number);
    return `${hr % 12 || 12}:${pad(mi)} ${hr < 12 ? 'am' : 'pm'}`;
  };
  function dateTime(inp) {
    const withDay = inp.type === 'datetime-local';
    const name = labelOf(inp);
    inp.classList.add('native');
    inp.tabIndex = -1;
    inp.setAttribute('aria-hidden', 'true');
    const box = h(`<span class="dt">${withDay ? `<button type="button" class="input dt__day" aria-label="${text(name)}: date">${icon('calendar')}<span></span></button>` : ''}
      <span class="input dt__time"><input type="text" autocomplete="off" spellcheck="false" aria-label="${text(name)}: time" /><button type="button" class="affix-btn" aria-label="Pick a time">${icon('clock')}</button></span></span>`);
    inp.after(box);
    const db = q('.dt__day', box), ti = q('input', box), tb = q('.affix-btn', box);
    const parts = () => (withDay ? inp.value.split('T') : ['', inp.value]);
    const sync = () => {
      const [d, t] = parts();
      if (db) db.lastElementChild.textContent = d ? longDay(d) : 'Pick a date';
      if (document.activeElement !== ti) ti.value = showTime(t);
      [db, ti, tb].forEach((x) => x && (x.disabled = inp.disabled));
    };
    const set = (d, t) => {
      const v = withDay ? `${d || ymd(new Date())}T${t || '20:00'}` : t;
      if (v !== inp.value) {
        inp.value = v;
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true }));
      }
      sync();
    };
    sync();
    new MutationObserver(sync).observe(inp, { attributes: true, attributeFilter: ['disabled'] });
    inp.addEventListener('focus', () => (db || ti).focus());
    if (db) db.onclick = () => (pop?.anchor === db ? closePop(true) : calendar(db, parts()[0], (d) => set(d, parts()[1])));
    const commit = () => {
      const t = readTime(ti.value);
      if (t) set(parts()[0], t);
      ti.value = showTime(parts()[1]);
    };
    ti.addEventListener('blur', commit);
    ti.addEventListener('focus', () => ti.select());
    ti.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') return commit();
      const by = { ArrowUp: 15, ArrowDown: -15 }[e.key];
      if (!by) return;
      e.preventDefault();
      const [hr, mi] = (readTime(ti.value) || parts()[1] || '20:00').split(':').map(Number);
      const n = (hr * 60 + mi + by + 1440) % 1440;
      set(parts()[0], `${pad(Math.floor(n / 60))}:${pad(n % 60)}`);
      ti.value = showTime(parts()[1]);
    });
    tb.onclick = () => {
      if (pop?.anchor === tb) return closePop(true);
      const now = parts()[1];
      menu(tb, Array.from({ length: 34 }, (_, i) => `${pad(Math.floor(i / 2) + 7)}:${i % 2 ? '30' : '00'}`).map((t) => ({ id: t, label: showTime(t), run: () => set(parts()[0], t) })));
      const near = qa('.pop .menu__item').findLast((x) => x.dataset.a <= now);
      near?.focus();
      near?.scrollIntoView({ block: 'center' });
    };
  }

  /* ---------- colour ---------- */
  const toHsv = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
    const hue = !d ? 0 : mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [hue * 60, mx ? d / mx : 0, mx];
  };
  const toHex = (hu, s, v) => {
    const f = (n) => {
      const k = (n + hu / 60) % 6;
      return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, '0');
    };
    return `#${f(5)}${f(3)}${f(1)}`;
  };
  function colour(inp) {
    const name = labelOf(inp) || 'Colour';
    inp.classList.add('native');
    inp.tabIndex = -1;
    inp.setAttribute('aria-hidden', 'true');
    const b = h(`<button type="button" class="swatch" aria-label="${text(name)}"><i></i></button>`);
    inp.before(b); // app.js writes the hex into whatever follows the input
    const sync = () => b.firstElementChild.style.setProperty('background', inp.value);
    sync();
    inp.addEventListener('focus', () => b.focus());
    b.onclick = () => {
      if (pop?.anchor === b) return closePop(true);
      let [hu, s, v] = toHsv(inp.value);
      const el = h(`<div class="colour" role="dialog" aria-label="${text(name)}">
        <div class="colour__area" tabindex="0" role="slider" aria-label="Shade. Arrow keys change it" aria-valuetext=""><i></i></div>
        <input type="range" class="colour__hue" min="0" max="359" step="1" aria-label="Hue" />
        <label class="input"><span class="input__affix">Hex</span><input type="text" maxlength="7" spellcheck="false" aria-label="Hex colour" /></label></div>`);
      const area = q('.colour__area', el), dot = q('i', area), hue = q('.colour__hue', el), hex = q('.input input', el);
      const draw = () => {
        area.style.setProperty('--hue', hu);
        dot.style.left = `${s * 100}%`;
        dot.style.top = `${(1 - v) * 100}%`;
        hue.value = hu;
        area.setAttribute('aria-valuetext', inp.value);
        if (document.activeElement !== hex) hex.value = inp.value;
      };
      const put = (val = toHex(hu, s, v)) => {
        inp.value = val;
        sync();
        draw();
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const at = (e) => {
        const r = area.getBoundingClientRect();
        s = clamp((e.clientX - r.left) / r.width, 0, 1);
        v = 1 - clamp((e.clientY - r.top) / r.height, 0, 1);
        put();
      };
      area.onpointerdown = (e) => (area.setPointerCapture(e.pointerId), at(e));
      area.onpointermove = (e) => area.hasPointerCapture(e.pointerId) && at(e);
      area.onkeydown = (e) => {
        const m = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, 0.02], ArrowDown: [0, -0.02] }[e.key];
        if (!m) return;
        e.preventDefault();
        s = clamp(s + m[0], 0, 1);
        v = clamp(v + m[1], 0, 1);
        put();
      };
      hue.oninput = () => ((hu = +hue.value), put());
      hex.oninput = () => {
        const val = `#${hex.value.replace('#', '')}`.toLowerCase();
        if (!/^#[0-9a-f]{6}$/.test(val)) return;
        [hu, s, v] = toHsv(val);
        put(val);
      };
      draw();
      openPop(b, el);
      area.focus();
    };
  }

  /* ---------- segmented controls, tabs and chips ---------- */
  // The selected look slides to the picked item, including when the page redraws around it.
  const lastSpot = {};
  const seen = new ResizeObserver((es) => es.forEach((e) => slide(e.target)));
  function slide(box) {
    const on = q(':scope > .on', box);
    const spot = on && on.offsetWidth ? [on.offsetLeft, on.offsetTop, on.offsetWidth, on.offsetHeight] : null;
    const put = (p) => ['--ix', '--iy', '--iw', '--ih'].forEach((k, i) => box.style.setProperty(k, `${p[i]}px`));
    box.classList.toggle('has-on', !!spot);
    if (!spot) return;
    if (!box.dataset.ready) {
      const was = box.id && lastSpot[box.id];
      if (was && was.join() !== spot.join()) (put(was), void box.offsetWidth);
      else put(spot);
      box.dataset.ready = '1';
      void box.offsetWidth;
    }
    put(spot);
    if (box.id) lastSpot[box.id] = spot;
  }
  function segState(box) {
    const items = qa(':scope > button', box);
    const on = items.find((b) => b.classList.contains('on'));
    items.forEach((b) => {
      b.setAttribute('aria-pressed', String(b === on));
      b.tabIndex = b === (on || items[0]) ? 0 : -1;
    });
    slide(box);
  }
  function seg(box) {
    box.dataset.ui = '1';
    box.setAttribute('role', 'group');
    segState(box);
    seen.observe(box);
    box.addEventListener('keydown', (e) => moveFocus(e, qa(':scope > button', box), 'h'));
  }

  /* ---------- tooltips ---------- */
  // Any title="" becomes a designed tooltip, on hover and on keyboard focus.
  let tip = null, tipFor = null, tipTimer = 0;
  const hideTip = () => (clearTimeout(tipTimer), tip?.remove(), (tip = tipFor = null));
  function tipText(el) {
    if (el.title) {
      el.dataset.tip = el.title;
      if (!el.textContent.trim() && !el.getAttribute('aria-label')) el.setAttribute('aria-label', el.title);
      else el.setAttribute('aria-description', el.title);
      el.removeAttribute('title');
    }
    return el.dataset.tip;
  }
  function showTip(el, wait) {
    if (tipFor === el) return;
    hideTip();
    const t = tipText(el);
    if (!t) return;
    tipFor = el;
    tipTimer = setTimeout(() => {
      if (!el.isConnected || pop?.anchor === el) return;
      tip = h(`<div class="tip" role="tooltip">${text(t)}</div>`);
      document.body.append(tip);
      const a = el.getBoundingClientRect();
      const side = el.closest('.side') && a.left < 90;
      const above = a.top - tip.offsetHeight - 7;
      tip.style.top = `${side ? a.top + a.height / 2 - tip.offsetHeight / 2 : above < 6 ? a.bottom + 7 : above}px`;
      tip.style.left = `${side ? a.right + 8 : clamp(a.left + a.width / 2 - tip.offsetWidth / 2, 8, innerWidth - tip.offsetWidth - 8)}px`;
    }, wait);
  }
  const tipped = (e) => {
    const el = e.target.closest?.('[title], [data-tip]');
    return el && el.tagName !== 'IFRAME' && el.tagName !== 'OPTION' ? el : null;
  };
  document.addEventListener('pointerover', (e) => {
    const el = tipped(e);
    el ? showTip(el, el.dataset.tipFast != null ? 0 : 300) : hideTip();
  });
  document.addEventListener('focusin', (e) => {
    const el = tipped(e);
    if (el && el === e.target && el.matches(':focus-visible')) showTip(el, 300);
    else hideTip();
  });
  ['pointerdown', 'scroll', 'keydown'].forEach((n) => document.addEventListener(n, hideTip, true));

  /* ---------- toasts ---------- */
  function toast(msg, ms, bad) {
    const box = q('#toast');
    if (!msg) return;
    qa('.toast', box).forEach((t) => t.dataset.msg === msg && t.remove());
    while (box.children.length > 2) box.firstElementChild.remove();
    const t = h(`<div class="toast ${bad ? 'bad' : ''}">${icon(bad ? 'alert' : 'ok', 18)}<span>${text(msg)}</span></div>`);
    t.dataset.msg = msg;
    box.append(t);
    setTimeout(() => {
      t.classList.add('is-out');
      setTimeout(() => t.remove(), 180);
    }, ms);
  }

  /* ---------- dialog ---------- */
  const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([hidden]):not(.native), textarea:not(:disabled), summary, [tabindex="0"]';
  const reach = (root) => qa(FOCUSABLE, root).filter((e) => e.tabIndex >= 0 && e.offsetParent !== null);
  let opener = null;
  function dialogOpened(wasHidden) {
    const card = q('#modalCard');
    if (wasHidden) opener = keyOf(document.activeElement);
    closePop();
    const h3 = q('h3', card);
    if (h3) (h3.id = 'modalTitle'), card.setAttribute('aria-labelledby', 'modalTitle');
    // Start in the first field. With no field, start on the dialog itself, so Enter can't confirm by accident.
    setTimeout(() => {
      if (q('#modal').classList.contains('hidden') || q('#modal').contains(document.activeElement)) return;
      (reach(card).find((e) => e.matches('input, textarea, .select')) || card).focus({ preventScroll: true });
    });
  }
  function dialogClosed() {
    closePop();
    const back = opener;
    opener = null;
    setTimeout(() => q('#modal').classList.contains('hidden') && (document.activeElement === document.body || q('#modal').contains(document.activeElement)) && back?.()?.focus({ preventScroll: true }));
  }
  document.addEventListener('keydown', (e) => {
    const m = q('#modal');
    if (e.key !== 'Tab' || m.classList.contains('hidden') || pop || q('.viewer')) return;
    const items = reach(m);
    if (!items.length) return;
    const first = items[0], last = items.at(-1), a = document.activeElement;
    if (!m.contains(a) || (e.shiftKey ? a === first || a === q('#modalCard') : a === last)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  });

  /* ---------- focus that survives a redraw ---------- */
  // Pages redraw by replacing their HTML. Remember which control had focus and hand it back to the new copy.
  function keyOf(el) {
    if (!el || el === document.body) return null;
    if (el.isConnected && el.closest('.side')) return () => el;
    const real = el.classList.contains('select') ? el.previousElementSibling : el;
    if (!real) return null;
    const sel = real.id
      ? `#${CSS.escape(real.id)}`
      : (() => {
          const d = [...real.attributes].filter((a) => /^data-(?!tip|ready|open|ui)/.test(a.name));
          return d.length ? real.tagName.toLowerCase() + d.map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('') : '';
        })();
    const isSelect = real !== el;
    return () => {
      if (el.isConnected) return el;
      const found = sel && q(sel);
      return found && isSelect ? found.nextElementSibling : found;
    };
  }
  let held = null;
  document.addEventListener('focusin', (e) => (held = { el: e.target, key: keyOf(e.target) }));
  document.addEventListener('pointerdown', (e) => held && !held.el.contains(e.target) && !e.target.closest('button, input, a, label, summary') && (held = null), true);
  function restoreFocus() {
    if (!held || held.el.isConnected || document.activeElement !== document.body) return;
    const el = held.key?.();
    held = null;
    if (el && !el.disabled && el.offsetParent) el.focus({ preventScroll: true });
  }

  /* ---------- drawing the designed controls ---------- */
  const THUMB = '.trow > img, .an-srow > img, .comp img, .match-best img, .q-head img, .hero img, .dp-row img, .h-row > img, .ai-ref-img img, .ai-compare img';
  function enhance(root) {
    if (root.nodeType !== 1) return;
    const all = (s) => (root.matches(s) ? [root, ...qa(s, root)] : qa(s, root));
    all('select:not(.native)').forEach(select);
    all('input[type="datetime-local"]:not(.native), input[type="time"]:not(.native)').forEach(dateTime);
    all('input[type="color"]:not(.native)').forEach(colour);
    all('.seg:not([data-ui]), .tabs:not([data-ui])').forEach(seg);
    all('button.chip').forEach((b) => b.setAttribute('aria-pressed', String(b.classList.contains('on'))));
    // Photos open the viewer; make that reachable from the keyboard too.
    all(THUMB).forEach((i) => {
      if (i.closest('a, button')) return;
      i.tabIndex = 0;
      i.setAttribute('role', 'button');
      i.setAttribute('aria-label', 'View photo');
    });
    // A photo that won't load leaves a plain tile, not a broken-image mark.
    all('img').forEach((i) => i.addEventListener('error', () => i.classList.add('is-broken'), { once: true }));
    // Inputs with no visible label are named by their placeholder.
    all('input:not(.native), textarea').forEach((i) => {
      if (i.type === 'hidden' || i.type === 'file' || i.getAttribute('aria-label') || i.closest('label')) return;
      const n = i.title || i.placeholder;
      if (n) i.setAttribute('aria-label', n);
    });
  }
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('img[role="button"]')) (e.preventDefault(), e.target.click());
  });
  // The + and − beside a number box.
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-stepby]');
    const i = b && q('input', b.closest('.input'));
    if (!i || i.disabled) return;
    +b.dataset.stepby > 0 ? i.stepUp() : i.stepDown();
    i.dispatchEvent(new Event('input', { bubbles: true }));
    i.dispatchEvent(new Event('change', { bubbles: true }));
  });

  new MutationObserver((list) => {
    const states = new Set();
    let added = false;
    for (const m of list) {
      if (m.type === 'childList') {
        m.addedNodes.forEach(enhance);
        added ||= m.addedNodes.length > 0;
        const box = m.target.closest?.('.seg[data-ui], .tabs[data-ui]');
        if (box) states.add(box);
      } else {
        const box = m.target.parentElement;
        if (box?.dataset.ui) states.add(box);
        else if (m.target.matches('button.chip')) m.target.setAttribute('aria-pressed', String(m.target.classList.contains('on')));
      }
    }
    states.forEach(segState);
    if (pop && !pop.anchor.isConnected) closePop();
    if (tipFor && !tipFor.isConnected) hideTip();
    if (added) restoreFocus();
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  enhance(document.body);

  /* ---------- quick menu ---------- */
  // ⌘K / Ctrl+K: type to find a page or an action. items(): [{ label, group, icon, words, run }]
  function commands(items) {
    if (q('.cmdk')) return;
    const back = keyOf(document.activeElement);
    closePop();
    const wrap = h(`<div class="modal cmdk"><div class="cmdk__card" role="dialog" aria-modal="true" aria-label="Search and jump">
      <label class="cmdk__input">${icon('search', 18)}<input type="text" placeholder="Go to a page or find a setting" role="combobox" aria-expanded="true" aria-controls="cmdkList" aria-label="Search and jump" spellcheck="false" /></label>
      <div class="cmdk__list" id="cmdkList" role="listbox"></div></div></div>`);
    const inp = q('input', wrap), list = q('.cmdk__list', wrap);
    let found = [], at = 0;
    const close = (refocus) => (wrap.remove(), refocus && back?.()?.focus());
    const run = (n) => found[n] && (close(), found[n].run());
    const mark = (n) => {
      at = n;
      qa('[role="option"]', list).forEach((r, i) => (r.classList.toggle('is-at', i === n), r.setAttribute('aria-selected', String(i === n))));
      inp.setAttribute('aria-activedescendant', `cmdk-${n}`);
    };
    const draw = () => {
      const words = inp.value.toLowerCase().split(/\s+/).filter(Boolean);
      const all = items.filter((i) => words.every((w) => ` ${i.label} ${i.group} ${i.words || ''}`.toLowerCase().includes(` ${w}`)));
      // What you typed starting a name comes first ("sold" means Sold, not Relist's "unsold").
      const first = (i) => !words.length || i.label.toLowerCase().startsWith(words[0]);
      found = [...all.filter(first), ...all.filter((i) => !first(i))];
      let g = '';
      list.innerHTML = found.length
        ? found.map((i, n) => `${i.group !== g ? `<div class="cmdk__group">${text((g = i.group))}</div>` : ''}<div class="menu__item" role="option" id="cmdk-${n}" data-n="${n}">${icon(i.icon, 17)}<span>${text(i.label)}</span></div>`).join('')
        : '<p class="cmdk__none">Nothing matches.</p>';
      qa('[data-n]', list).forEach((r) => ((r.onpointermove = () => mark(+r.dataset.n)), (r.onclick = () => run(+r.dataset.n))));
      mark(0);
    };
    inp.oninput = draw;
    wrap.onkeydown = (e) => {
      if (e.key === 'Escape') close(true);
      else if (e.key === 'Enter') run(at);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        mark(found.length ? (at + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length : 0);
        q('.is-at', list)?.scrollIntoView({ block: 'nearest' });
      } else if (e.key !== 'Tab') return;
      e.preventDefault();
      e.stopPropagation();
    };
    wrap.onpointerdown = (e) => e.target === wrap && close(true);
    document.body.append(wrap);
    draw();
    inp.focus();
  }

  /* ---------- small pieces used in page HTML ---------- */
  // A text or number box with something before or after it: field('id="x" type="number"', { pre: '$', suf: 'mm', step: true }).
  const field = (attrs, { pre = '', suf = '', step = false, cls = '' } = {}) =>
    `<span class="input ${cls}">${pre ? `<span class="input__affix">${pre}</span>` : ''}<input ${attrs} />${suf ? `<span class="input__affix">${suf}</span>` : ''}${
      step ? `<span class="stepper"><button type="button" class="affix-btn" data-stepby="-1" tabindex="-1" aria-label="Less">${icon('minus', 14)}</button><button type="button" class="affix-btn" data-stepby="1" tabindex="-1" aria-label="More">${icon('plus', 14)}</button></span>` : ''
    }</span>`;
  const empty = (title, body = '', { icon: ic = '', bad = false, action = '' } = {}) =>
    `<div class="empty ${bad ? 'bad' : ''}">${ic || bad ? `<span class="empty__icon">${icon(bad ? 'alert' : ic, 20)}</span>` : ''}<h3 class="empty__title">${title}</h3>${body ? `<p>${body}</p>` : ''}${action ? `<div class="empty__do">${action}</div>` : ''}</div>`;
  // Grey rows in the shape of the list that's on its way.
  const skeleton = (rows = 6) =>
    `<div class="skel-rows" role="status" aria-label="Loading">${Array.from({ length: rows }, (_, i) => `<div class="skel-row"><span class="skel skel--pic"></span><span class="skel-row__text"><span class="skel" style="width:${62 - ((i * 17) % 31)}%"></span><span class="skel skel--sub" style="width:${30 - ((i * 7) % 13)}%"></span></span><span class="skel skel--num"></span><span class="skel skel--num"></span></div>`).join('')}</div>`;
  const skelStats = (n) => `<div class="stats" aria-hidden="true">${'<div><span class="skel" style="width:70px;height:12px"></span><b><span class="skel" style="width:96px;height:20px"></span></b></div>'.repeat(n)}</div>`;

  return { menu, closePop, moveFocus, toast, dialogOpened, dialogClosed, commands, field, empty, skeleton, skelStats, forgetFocus: () => (held = null) };
})();
