import { preferredLocale } from "../../editor/ui/i18n.js";
import { translateGeneratorString } from "./translations.js";

(function () {
  "use strict";

  const saved = (() => { try { return localStorage.getItem("ofmp.locale") || ""; } catch { return ""; } })();
  const requested = new URLSearchParams(location.search).get("lang") || "";
  const locale = preferredLocale(requested || saved || navigator.languages?.find(Boolean) || navigator.language);
  const originals = new WeakMap();
  const originalAttributes = new WeakMap();
  const excludedText = "#name-grid, [data-no-translate]";

  const translate = value => locale === "en" ? translateGeneratorString(value) : value;

  function translateNode(node) {
    if (!(node instanceof Text) || node.parentElement?.closest(excludedText)) return;
    const previous = originals.get(node);
    const source = previous?.display === node.nodeValue ? previous.source : node.nodeValue || "";
    const leading = source.match(/^\s*/)?.[0] || "";
    const trailing = source.match(/\s*$/)?.[0] || "";
    const core = source.slice(leading.length, source.length - trailing.length || undefined);
    const next = `${leading}${translate(core)}${trailing}`;
    originals.set(node, { source, display: next });
    if (node.nodeValue !== next) node.nodeValue = next;
  }

  function translateElement(element) {
    if (!(element instanceof Element) || element.closest("[data-no-translate]")) return;
    for (const attribute of ["aria-label", "placeholder", "title", "label"]) {
      if (!element.hasAttribute(attribute)) continue;
      let attributes = originalAttributes.get(element);
      if (!attributes) originalAttributes.set(element, (attributes = new Map()));
      const value = element.getAttribute(attribute);
      const previous = attributes.get(attribute);
      const source = previous?.display === value ? previous.source : value;
      const next = translate(source);
      attributes.set(attribute, { source, display: next });
      if (value !== next) element.setAttribute(attribute, next);
    }
  }

  function translateTree(root = document) {
    if (root instanceof Text) translateNode(root);
    else {
      if (root instanceof Element) translateElement(root);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) translateNode(node);
      if (root.querySelectorAll) root.querySelectorAll("*").forEach(translateElement);
    }
  }

  document.documentElement.lang = locale;
  document.title = translate(document.title);
  translateTree();
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "characterData") translateNode(record.target);
      else {
        record.addedNodes.forEach((node) => {
          if (node.nodeType === Node.TEXT_NODE) translateNode(node);
          else if (node.nodeType === Node.ELEMENT_NODE) translateTree(node);
        });
        if (record.type === "attributes") translateElement(record.target);
      }
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-label", "placeholder", "title", "label"] });
})();
