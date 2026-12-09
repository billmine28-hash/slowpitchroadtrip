// Home page animations. Does nothing for visitors who turn motion off.
(function () {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // headings slide up when they come on screen
  var io = new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('tx-on'); io.unobserve(e.target); } });
  }, { rootMargin: '0px 0px -10% 0px' });
  document.querySelectorAll('main section h2, main section h3').forEach(function (el) { el.classList.add('tx-rise'); io.observe(el); });
  // intro sentences light up word by word as you scroll
  var paras = [].slice.call(document.querySelectorAll('main section[aria-labelledby="e-h"] > p:not([class]), main section p.lede, #a-h + p'))
    .filter(function (p) { return !p.children.length; });
  paras.forEach(function (p) {
    var words = p.textContent.trim().split(/\s+/); p.textContent = '';
    words.forEach(function (w) { var s = document.createElement('span'); s.className = 'tx-w'; s.textContent = w; p.append(s, ' '); });
  });
  function light() {
    var vh = innerHeight, end = scrollY + vh >= document.documentElement.scrollHeight - 5;
    paras.forEach(function (p) {
      var top = p.getBoundingClientRect().top, k = end ? 1 : Math.min(Math.max((vh * .95 - top) / (vh * .4), 0), 1);
      var s = p.querySelectorAll('.tx-w'), n = Math.round(k * s.length);
      s.forEach(function (el, i) { el.classList.toggle('tx-on', i < n); });
    });
  }
  addEventListener('scroll', light, { passive: true }); addEventListener('resize', light); light();
})();
(function () {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // cards slide in one after another
  var cards = new IntersectionObserver(function (es) {
    es.filter(function (e) { return e.isIntersecting; }).forEach(function (e, i) {
      var c = e.target; cards.unobserve(c);
      setTimeout(function () {
        c.classList.add('fx-go'); c.classList.remove('fx-wait');
        setTimeout(function () { c.classList.remove('fx-go'); }, 700);
      }, i * 150);
    });
  }, { rootMargin: '0px 0px -8% 0px' });
  function addCards() {
    document.querySelectorAll('.tile, .deal, .watch-item, #upcoming .wrap > div > *, #upcoming li, .g-next, .g-box').forEach(function (c) {
      if (c.classList.contains('fx-card')) return;
      c.classList.add('fx-card', 'fx-wait'); cards.observe(c);
    });
  }
  addCards();
  new MutationObserver(addCards).observe(document.querySelector('main'), { childList: true, subtree: true });
  // numbers count up when they come on screen
  var nums = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      var el = e.target, end = parseInt(el.textContent, 10);
      if (!e.isIntersecting || !end) return;
      nums.unobserve(el);
      var t0 = performance.now();
      el.textContent = '0';
      (function step(t) {
        var k = Math.min(Math.max((t - t0) / 1600, 0), 1);
        el.textContent = Math.round(end * (1 - Math.pow(1 - k, 3)));
        if (k < 1) requestAnimationFrame(step);
      })(t0);
    });
  });
  ['g-days', 'g-n'].forEach(function (id) { nums.observe(document.getElementById(id)); });
})();
