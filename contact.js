// Copy button on the contact page.
document.getElementById('copy-mail').onclick = function () {
  var note = document.getElementById('copy-note');
  var done = function () { note.textContent = 'Copied ja@vortex1.dev.'; };
  if (navigator.clipboard) navigator.clipboard.writeText('ja@vortex1.dev').then(done, function () { note.textContent = 'Copy failed. The address is ja@vortex1.dev.'; });
  else note.textContent = 'The address is ja@vortex1.dev.';
};
