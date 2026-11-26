/*
 * Hisaab: the only script. Small enhancements on top of pages that already work without it:
 *  1. toasts get a close button and success messages fade away on their own
 *  2. the group share link gets a "Copy link" button
 *  3. a live calculator on the expense form (integer paise, mirroring src/ledger/split.ts)
 * The server re-validates everything.
 */

/* ---- 1 + 2: toasts and copy-to-clipboard ---------------------------------------------------- */
(function () {
  'use strict';

  function dismiss(toast) {
    if (toast.classList.contains('leaving')) return;
    toast.classList.add('leaving');
    toast.addEventListener('animationend', function () {
      var list = toast.parentNode;
      toast.remove();
      if (list && !list.children.length) list.remove();
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-toast]'), function (toast) {
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'close';
    close.setAttribute('aria-label', 'Dismiss');
    close.textContent = '×';
    close.addEventListener('click', function () {
      dismiss(toast);
    });
    toast.appendChild(close);
    if (toast.getAttribute('data-toast') === 'success') {
      setTimeout(function () {
        dismiss(toast);
      }, 6000);
    }
  });

  Array.prototype.forEach.call(document.querySelectorAll('[data-select-all]'), function (input) {
    input.addEventListener('focus', function () {
      input.select();
    });
  });

  Array.prototype.forEach.call(document.querySelectorAll('[data-copy]'), function (button) {
    var input = document.querySelector(button.getAttribute('data-copy'));
    if (!input) return;
    var label = button.textContent;
    button.hidden = false;
    button.addEventListener('click', function () {
      var done = function () {
        button.textContent = 'Copied ✓';
        button.classList.add('copied');
        setTimeout(function () {
          button.textContent = label;
          button.classList.remove('copied');
        }, 2000);
      };
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(input.value).then(done, function () {
          input.select();
        });
      } else {
        input.select();
        try {
          if (document.execCommand('copy')) done();
        } catch {
          /* the text is selected; the person can copy it by hand */
        }
      }
    });
  });
})();

/* ---- 3: live split calculator --------------------------------------------------------------- */
(function () {
  'use strict';

  var form = document.getElementById('expense-form');
  if (!form) return;

  var grouping = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

  function money(paise) {
    var sign = paise < 0 ? '-' : '';
    var abs = Math.abs(paise);
    var rupees = Math.floor(abs / 100);
    var rest = abs - rupees * 100;
    return sign + '₹' + grouping.format(rupees) + '.' + (rest < 10 ? '0' : '') + rest;
  }

  function parseMoney(text) {
    var raw = String(text || '').replace(/[\s,₹]/g, '');
    var m = /^(\d*)(?:\.(\d{0,2}))?$/.exec(raw);
    if (!raw || !m || (m[1] === '' && !m[2])) return null;
    return Number(m[1] || '0') * 100 + Number((m[2] || '').padEnd(2, '0'));
  }

  function parsePercent(text) {
    var m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(String(text || '').replace(/[\s%]/g, ''));
    return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : null;
  }

  function parseShares(text) {
    var t = String(text || '').trim();
    return /^\d+$/.test(t) && Number(t) > 0 ? Number(t) : null;
  }

  function percentText(bp) {
    var whole = Math.trunc(bp / 100);
    var frac = Math.abs(bp - whole * 100);
    return frac ? whole + '.' + String(frac).padStart(2, '0').replace(/0$/, '') : String(whole);
  }

  /* Largest remainder, ties to the lower user id: the same rule the server uses. */
  function apportion(total, people) {
    var sumW = people.reduce(function (s, p) {
      return s + p.weight;
    }, 0);
    if (!sumW) return {};
    var rows = people.map(function (p, i) {
      var scaled = total * p.weight;
      return { i: i, id: p.id, base: Math.floor(scaled / sumW), rem: scaled % sumW };
    });
    var left =
      total -
      rows.reduce(function (s, r) {
        return s + r.base;
      }, 0);
    rows
      .slice()
      .sort(function (a, b) {
        return b.rem - a.rem || a.i - b.i;
      })
      .forEach(function (r) {
        if (left > 0) {
          r.base += 1;
          left -= 1;
        }
      });
    var out = {};
    rows.forEach(function (r) {
      out[r.id] = r.base;
    });
    return out;
  }

  var amountInput = form.querySelector('#amount');
  var payerSelect = form.querySelector('#payer');
  var splitStatus = form.querySelector('#split-status');
  var paidStatus = form.querySelector('#paid-status');
  var rows = Array.prototype.slice.call(form.querySelectorAll('#split-rows li[data-user]'));

  /* ok: true = balanced (green), false = needs fixing (red), null = nothing to judge yet (grey) */
  function setStatus(el, text, ok) {
    el.textContent = text;
    el.className = 'status ' + (ok === null ? 'idle' : ok ? 'ok' : 'bad');
  }

  function update() {
    var total = parseMoney(amountInput.value);
    var checked = form.querySelector('input[name="method"]:checked');
    var method = checked ? checked.value : 'equal';

    var people = rows
      .map(function (li) {
        return {
          li: li,
          id: li.getAttribute('data-user'),
          on: li.querySelector('[data-include]').checked,
          exact: li.querySelector('[data-exact]').value,
          percent: li.querySelector('[data-percent]').value,
          shares: li.querySelector('[data-shares]').value,
          out: li.querySelector('[data-share]'),
        };
      })
      .sort(function (a, b) {
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

    people.forEach(function (p) {
      p.li.classList.toggle('off', !p.on);
      p.out.textContent = '';
    });
    var included = people.filter(function (p) {
      return p.on;
    });

    if (total === null || total === 0) {
      setStatus(splitStatus, 'Enter the amount to see everyone’s share.', null);
    } else if (!included.length) {
      setStatus(splitStatus, 'Tick at least one person.', false);
    } else if (method === 'equal') {
      var each = apportion(
        total,
        included.map(function (p) {
          return { id: p.id, weight: 1 };
        }),
      );
      included.forEach(function (p) {
        p.out.textContent = money(each[p.id]);
      });
      setStatus(splitStatus, 'Split ' + included.length + ' ways · ' + money(0) + ' left', true);
    } else if (method === 'exact') {
      var assigned = 0;
      var bad = false;
      included.forEach(function (p) {
        var v = parseMoney(p.exact);
        if (p.exact && v === null) bad = true;
        assigned += v || 0;
      });
      var left = total - assigned;
      if (bad) setStatus(splitStatus, 'One of the amounts isn’t a number.', false);
      else if (left >= 0) setStatus(splitStatus, money(left) + ' left', left === 0);
      else setStatus(splitStatus, money(-left) + ' over', false);
    } else if (method === 'percent') {
      var bp = 0;
      var valid = included.map(function (p) {
        var v = parsePercent(p.percent);
        bp += v || 0;
        return { id: p.id, weight: v || 0, p: p };
      });
      if (bp === 10000) {
        var owed = apportion(total, valid);
        valid.forEach(function (x) {
          x.p.out.textContent = money(owed[x.id]);
        });
        setStatus(splitStatus, '100% assigned · ' + money(0) + ' left', true);
      } else if (bp < 10000) {
        setStatus(splitStatus, percentText(10000 - bp) + '% left to assign', false);
      } else {
        setStatus(splitStatus, percentText(bp - 10000) + '% over', false);
      }
    } else {
      var weights = included.map(function (p) {
        return { id: p.id, weight: parseShares(p.shares) || 0, p: p };
      });
      var count = weights.reduce(function (s, w) {
        return s + w.weight;
      }, 0);
      var missing = weights.some(function (w) {
        return !w.weight;
      });
      var shares = apportion(total, weights);
      weights.forEach(function (w) {
        if (w.weight) w.p.out.textContent = money(shares[w.id]);
      });
      if (missing) setStatus(splitStatus, 'Everyone ticked needs at least 1 share.', false);
      else
        setStatus(
          splitStatus,
          count + (count === 1 ? ' share' : ' shares') + ' · ' + money(0) + ' left',
          true,
        );
    }

    if (payerSelect.value === 'multiple' && paidStatus) {
      var paid = 0;
      var junk = false;
      Array.prototype.forEach.call(form.querySelectorAll('[data-paid]'), function (input) {
        var v = parseMoney(input.value);
        if (input.value && v === null) junk = true;
        paid += v || 0;
      });
      if (total === null) setStatus(paidStatus, 'Enter the amount first.', null);
      else if (junk) setStatus(paidStatus, 'One of the amounts isn’t a number.', false);
      else if (paid <= total)
        setStatus(paidStatus, money(total - paid) + ' left to cover', paid === total);
      else setStatus(paidStatus, money(paid - total) + ' more than the total', false);
    }
  }

  form.addEventListener('input', update);
  form.addEventListener('change', update);
  update();
})();
