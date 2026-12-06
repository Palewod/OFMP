(() => {
  const android = document.documentElement.classList.contains('android-editor');
  const desktop = document.getElementById('desktopStartup');
  if (!android) document.querySelector('.start-screen').append(desktop.content);
  desktop.remove();
})();
