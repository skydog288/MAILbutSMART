// Theme früh setzen (vor dem ersten Rendern), damit nichts flackert.
(function () {
  var t = null;
  try { t = localStorage.getItem('mbs.theme'); } catch (e) { /* ignorieren */ }
  if (t === 'outlook') document.documentElement.setAttribute('data-theme', 'outlook');
})();
