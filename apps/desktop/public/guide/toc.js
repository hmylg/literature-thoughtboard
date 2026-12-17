// Highlight the section currently in view in the persistent contents.
// Kept in its own file so the page also works under the app's
// script-src 'self' content security policy.
(function () {
  var links = Array.prototype.slice.call(document.querySelectorAll('.toc a'));
  var targets = links.map(function (a) { return document.querySelector(a.getAttribute('href')); });
  if (!('IntersectionObserver' in window)) return;
  var observer = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      var i = targets.indexOf(entry.target);
      links.forEach(function (a, j) { if (j === i) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current'); });
    });
  }, { rootMargin: '-20% 0px -70% 0px' });
  targets.forEach(function (t) { if (t) observer.observe(t); });
})();
