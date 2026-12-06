const html = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

export function nameGeneratorToggleMarkup(enabled, target = 'featureName') {
  return enabled
    ? `<button type="button" class="name-generator-toggle" data-name-generator-toggle data-name-generator-target="${html(target)}" aria-label="打开地名生成器"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.5 14.8 9.2 22.5 12 14.8 14.8 12 22.5 9.2 14.8 1.5 12 9.2 9.2Z"/></svg></button>`
    : '';
}
