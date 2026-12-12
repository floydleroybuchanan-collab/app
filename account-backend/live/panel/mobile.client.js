// Chooses the panel layout before the page draws: phones/tablets get the mobile layout, computers keep the desktop layout.
// A "Desktop view" / "Mobile view" switch is remembered on this device.
(function () {
  var KEY = 'charm_view', pref = null;
  try { pref = localStorage.getItem(KEY); } catch (e) {}
  var ua = navigator.userAgent || '';
  var uaMobile = /Android|iPhone|iPod|iPad|Windows Phone|IEMobile|Opera Mini|Mobile|Silk|Kindle/i.test(ua);
  var hint = navigator.userAgentData && navigator.userAgentData.mobile;
  var touchSmall = window.matchMedia && matchMedia('(pointer:coarse)').matches && Math.min(screen.width, screen.height) <= 900;
  var mobile = pref ? pref === 'mobile' : !!(hint || uaMobile || touchSmall);
  var root = document.documentElement;
  root.classList.toggle('m', mobile);
  window.charmSetView = function (v) { try { localStorage.setItem(KEY, v); } catch (e) {} location.reload(); };

  function switcher() {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'view-switch';
    b.textContent = mobile ? 'Desktop view' : 'Mobile view';
    b.onclick = function () { window.charmSetView(mobile ? 'desktop' : 'mobile'); };
    return b;
  }

  // Tables become stacked cards on phones: give each cell its column name.
  function labelTables(scope) {
    (scope || document).querySelectorAll('table').forEach(function (t) {
      var heads = Array.prototype.map.call(t.querySelectorAll('thead th'), function (th) { return th.textContent.trim(); });
      if (!heads.length) return;
      t.querySelectorAll('tbody tr').forEach(function (tr) {
        Array.prototype.forEach.call(tr.children, function (td, i) { if (!td.hasAttribute('data-label') && heads[i]) td.setAttribute('data-label', heads[i]); });
      });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    var right = document.querySelector('.header-right');
    if (right) right.prepend(switcher());
    if (!mobile) return;

    // Menu button that opens and closes the section list.
    var header = document.querySelector('#app header'), nav = document.getElementById('nav');
    if (header && nav) {
      var menu = document.createElement('button');
      menu.type = 'button'; menu.className = 'menu-toggle'; menu.setAttribute('aria-controls', 'nav'); menu.setAttribute('aria-expanded', 'false');
      menu.textContent = '☰ Menu';
      var setOpen = function (open) { root.classList.toggle('nav-open', open); menu.setAttribute('aria-expanded', String(open)); };
      menu.onclick = function () { setOpen(!root.classList.contains('nav-open')); };
      header.insertBefore(menu, header.firstChild);
      nav.addEventListener('click', function (e) { if (e.target.closest('button')) { setOpen(false); window.scrollTo(0, 0); } });
    }
    var content = document.getElementById('content');
    labelTables(content);
    new MutationObserver(function () { labelTables(content); }).observe(content, { childList: true, subtree: true });
  });
})();
