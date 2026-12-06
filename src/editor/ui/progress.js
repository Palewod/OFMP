let active = 0;
const frame = () =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, 32);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      setTimeout(resolve, 0);
    });
  });
export async function runProgress(label, work) {
  const id = ++active;
  let root = document.getElementById('operationProgress');
  if (!root) {
    root = document.createElement('div');
    root.id = 'operationProgress';
    root.innerHTML = '<span></span><progress max="100"></progress>';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    document.body.append(root);
  }
  root.hidden = false;
  const update = async (percent, text = label) => {
    if (id !== active) return;
    root.querySelector('span').textContent = text;
    const bar = root.querySelector('progress');
    if (percent == null) bar.removeAttribute('value');
    else bar.value = Math.max(0, Math.min(100, percent));
    await frame();
  };
  await update(null);
  try {
    const result = await work(update);
    await update(100, label + ' · 完成');
    return result;
  } finally {
    setTimeout(() => {
      if (id === active) root.hidden = true;
    }, 500);
  }
}
