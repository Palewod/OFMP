export function lockIcon(locked) {
  return `<svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="9" width="12" height="9" rx="2" ${locked?'fill="currentColor" fill-opacity=".22"':''}/><path d="${locked?'M6 9V6a4 4 0 0 1 8 0v3':'M6 9V5a4 4 0 0 1 8-1'}"/><path d="M10 12v3"/></svg>`;
}
export function eyeIcon(visible){return `<svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${visible?'<path d="M1 10Q10-2 19 10Q10 22 1 10Z"/><circle cx="10" cy="10" r="3"/>':'<path d="M2 7Q10 17 18 7M3 10l-1 3m5-1-1 4m6-4 1 4m3-6 2 3"/>'}</svg>`;}
