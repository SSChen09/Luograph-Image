// Shared page background: the Bing wallpaper slideshow, with SITE_BACKGROUND
// taking precedence. Both index.html and admin.html load this file so the
// upload page and the dashboard always show the same backdrop.
(function () {
  'use strict';

  var configPromise = fetch('/api/config', { credentials: 'same-origin' })
    .then(function (res) { return res.ok ? res.json() : null; })
    .catch(function () { return null; });

  // Other page scripts reuse this request instead of fetching /api/config again.
  window.__siteConfig = configPromise;

  var backdrop = document.getElementById('backdrop');
  if (!backdrop) return;

  var custom = false;

  configPromise.then(function (config) {
    if (!config || !config.backgroundImage) return;
    custom = true;
    backdrop.textContent = '';
    backdrop.style.backgroundImage = 'url("' + String(config.backgroundImage).replace(/"/g, '%22') + '")';
    backdrop.classList.add('is-custom');
  });

  fetch('/api/bing/wallpaper', { credentials: 'same-origin' }).then(function (res) {
    if (!res.ok) throw new Error('wallpaper unavailable');
    return res.json();
  }).then(function (payload) {
    if (custom) return;
    var images = ((payload && payload.data) || []).filter(function (image) {
      return image && image.url;
    }).slice(0, 5);
    if (!images.length) return;
    // The 30s cycle assumes five slides; repeat a shorter set so no gap of
    // bare background appears between wallpapers.
    var slides = images.slice();
    while (slides.length < 5) slides = slides.concat(images);
    // Align every page to one wall-clock cycle, so opening the upload page and
    // the dashboard (or two tabs) shows the same wallpaper at the same moment.
    var phase = ((Date.now() / 1000) % 30).toFixed(2);
    slides.slice(0, 5).forEach(function (image, index) {
      if (custom) return;
      var url = /^https?:/.test(image.url) ? image.url : 'https://cn.bing.com' + image.url;
      var figure = document.createElement('figure');
      figure.style.backgroundImage = 'url("' + url.replace(/"/g, '%22') + '")';
      figure.style.animationDelay = (index * 6 - phase) + 's';
      backdrop.appendChild(figure);
    });
  }).catch(function () { /* the CSS fallback is already painted */ });
})();
