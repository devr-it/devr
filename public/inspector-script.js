/*
 * Devr visual editor, inside the preview. In edit mode it outlines what
 * the pointer is over, selects on click and reports the element to the
 * workbench, including where it is written in the code (data-devr-loc,
 * stamped by the starter's dev build) and where its component is used
 * (data-devr-use). Text is edited in place; the workbench writes the
 * change to the source and the dev server reloads it. Everything drawn here
 * lives in one overlay that is removed when edit mode ends.
 */
(function () {
  if (window.__devrVisualEditor) {
    return;
  }

  window.__devrVisualEditor = true;

  var LOC = 'data-devr-loc';
  var USE = 'data-devr-use';

  // Projects made before Devr got its name carry the previous one in their stamps.
  var OLD = 'data-' + ['ship', 'yard'].join('');
  var ACCENT = '#0d99ff';

  var active = false;
  var overlay = null;
  var hoverBox = null;
  var selectBox = null;
  var selectLabel = null;
  var hovered = null;
  var selected = null;
  var editing = null;
  var frame = 0;
  var observer = null;
  var refreshTimer = 0;
  var lastSent = '';
  var pendingText = null;

  var raf =
    window.requestAnimationFrame ||
    function (callback) {
      return setTimeout(callback, 16);
    };
  var cancelRaf = window.cancelAnimationFrame || clearTimeout;

  function post(message) {
    window.parent.postMessage(message, '*');
  }

  function classOf(element) {
    var value = element.getAttribute('class') || '';
    return typeof value === 'string' ? value : '';
  }

  function textOnly(element) {
    if (!element.childNodes.length) {
      return false;
    }

    for (var index = 0; index < element.childNodes.length; index++) {
      if (element.childNodes[index].nodeType !== 3) {
        return false;
      }
    }

    return true;
  }

  function sameLoc(element) {
    var loc = element.getAttribute(LOC);
    var use = element.getAttribute(USE);
    var attribute = loc ? LOC : use ? USE : null;

    if (!attribute) {
      return [element];
    }

    var value = loc || use;
    var all = document.querySelectorAll('[' + attribute + ']');
    var found = [];

    for (var index = 0; index < all.length; index++) {
      if (all[index].getAttribute(attribute) === value) {
        found.push(all[index]);
      }
    }

    return found;
  }

  function computedStyles(element) {
    var style = window.getComputedStyle(element);
    var names = [
      'color',
      'background-color',
      'font-size',
      'font-weight',
      'text-align',
      'padding',
      'margin',
      'border-radius',
      'display',
    ];
    var result = {};

    names.forEach((name) => {
      result[name] = style.getPropertyValue(name);
    });

    return result;
  }

  function path(element) {
    var parts = [];
    var current = element;

    while (current && current !== document.body && parts.length < 5) {
      var classes = classOf(current).trim().split(/\s+/)[0];
      parts.unshift(current.tagName.toLowerCase() + (current.id ? '#' + current.id : classes ? '.' + classes : ''));
      current = current.parentElement;
    }

    return parts.join(' > ');
  }

  function describe(element) {
    var rect = element.getBoundingClientRect();
    var classes = classOf(element);
    var text = (element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    var tag = element.tagName.toLowerCase();
    var group = sameLoc(element);

    return {
      tagName: element.tagName,
      className: classes,
      classAttr: classes,
      id: element.id || '',
      textContent: text,
      styles: computedStyles(element),
      hasChildElements: element.children.length > 0,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, top: rect.top, left: rect.left },
      selector: tag + (element.id ? '#' + element.id : ''),
      displayText: '<' + tag + '>' + text.slice(0, 50) + '</' + tag + '>',
      elementPath: path(element),

      // Visual editor
      loc: element.getAttribute(LOC),
      use: element.getAttribute(USE),
      textOnly: textOnly(element),
      isImage: tag === 'img',
      src: tag === 'img' ? element.getAttribute('src') || '' : undefined,
      count: group.length,
      index: Math.max(0, group.indexOf(element)),
      hidden: window.getComputedStyle(element).display === 'none',
    };
  }

  /* ---------- Overlay ---------- */

  function box(width) {
    var element = document.createElement('div');
    element.style.cssText =
      'position:fixed;box-sizing:border-box;pointer-events:none;display:none;border-radius:3px;transition:all 60ms ease-out;' +
      'border:' +
      width +
      'px solid ' +
      ACCENT +
      ';';
    overlay.appendChild(element);

    return element;
  }

  function ensureOverlay() {
    if (overlay) {
      return;
    }

    overlay = document.createElement('div');
    overlay.setAttribute('data-devr-overlay', '');
    overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    hoverBox = box(1);
    hoverBox.style.opacity = '0.7';
    selectBox = box(2);
    selectLabel = document.createElement('div');
    selectLabel.style.cssText =
      'position:absolute;left:-2px;top:-22px;padding:2px 6px;border-radius:4px;background:' +
      ACCENT +
      ';color:#fff;' +
      'font:500 11px/16px -apple-system,system-ui,sans-serif;white-space:nowrap;';
    selectBox.appendChild(selectLabel);
    document.documentElement.appendChild(overlay);
  }

  function place(element, target) {
    if (!target || !target.isConnected) {
      element.style.display = 'none';
      return;
    }

    var rect = target.getBoundingClientRect();
    element.style.display = rect.width || rect.height ? 'block' : 'none';
    element.style.left = rect.left + 'px';
    element.style.top = rect.top + 'px';
    element.style.width = rect.width + 'px';
    element.style.height = rect.height + 'px';
  }

  function tick() {
    frame = 0;

    if (!active || !overlay) {
      return;
    }

    place(hoverBox, hovered && hovered !== selected ? hovered : null);
    place(selectBox, selected);

    if (selected) {
      var rect = selected.getBoundingClientRect();
      // No room above (for example a full-page element): the label goes inside the box.
      selectLabel.style.top = rect.top < 24 ? '2px' : '-22px';
      selectLabel.style.left = rect.top < 24 ? '2px' : '-2px';
    }

    frame = raf(tick);
  }

  /* ---------- Selection ---------- */

  function chooseStamps() {
    if (!document.querySelector('[data-devr-loc],[data-devr-use]')) {
      var old = Boolean(document.querySelector('[' + OLD + '-loc],[' + OLD + '-use]'));
      LOC = old ? OLD + '-loc' : 'data-devr-loc';
      USE = old ? OLD + '-use' : 'data-devr-use';
    } else {
      LOC = 'data-devr-loc';
      USE = 'data-devr-use';
    }
  }

  function hasStamps() {
    chooseStamps();

    return Boolean(document.querySelector('[' + LOC + '],[' + USE + ']'));
  }

  function pick(target) {
    if (!target || target.nodeType !== 1 || (overlay && overlay.contains(target))) {
      return null;
    }

    // Icons: the whole <svg>, not one of its paths.
    var svg = target.closest && target.closest('svg');

    if (svg) {
      target = svg;
    }

    if (hasStamps()) {
      var stamped = target.closest('[' + LOC + '],[' + USE + ']');

      if (stamped) {
        target = stamped;
      }
    }

    return target === document.body || target === document.documentElement ? null : target;
  }

  function send(type) {
    if (!selected) {
      return;
    }

    var info = describe(selected);
    lastSent = info.classAttr + '\u0000' + info.textContent + '\u0000' + info.hidden;
    post({ type, elementInfo: info });
  }

  function select(element) {
    if (editing) {
      finishText(true);
    }

    selected = element;

    if (selected) {
      selectLabel.textContent = selected.tagName.toLowerCase();
      send('INSPECTOR_CLICK');
    }
  }

  // After the dev server reloads a change, follow the element and report its new classes and text.
  function refresh() {
    refreshTimer = 0;

    if (!selected || editing) {
      return;
    }

    if (!selected.isConnected) {
      var loc = selected.getAttribute(LOC);
      var use = selected.getAttribute(USE);
      var lost = selected;
      var match = null;

      if (loc || use) {
        var all = document.querySelectorAll('[' + (loc ? LOC : USE) + ']');
        var same = [];

        for (var index = 0; index < all.length; index++) {
          if (all[index].getAttribute(loc ? LOC : USE) === (loc || use)) {
            same.push(all[index]);
          }
        }

        match = same[Math.min(lost.__devrIndex || 0, same.length - 1)] || null;
      }

      selected = match;

      if (!selected) {
        post({ type: 'DEVR_EDIT_LOST' });
        return;
      }
    }

    var info = describe(selected);
    selected.__devrIndex = info.index;

    var key = info.classAttr + '\u0000' + info.textContent + '\u0000' + info.hidden;

    if (key !== lastSent) {
      send('DEVR_EDIT_UPDATE');
    }
  }

  function scheduleRefresh() {
    if (!refreshTimer) {
      refreshTimer = setTimeout(refresh, 80);
    }
  }

  /* ---------- Text in place ---------- */

  function startText() {
    if (!selected || !textOnly(selected) || editing) {
      return;
    }

    var element = selected;
    var nodes = Array.prototype.slice.call(element.childNodes);
    editing = {
      element,
      nodes,
      originals: nodes.map((node) => {
        return node.data;
      }),
      text: element.textContent,
      outline: element.style.outline,
      cursor: element.style.cursor,
    };

    try {
      element.setAttribute('contenteditable', 'plaintext-only');
    } catch (error) {
      element.setAttribute('contenteditable', 'true');
    }

    if (element.contentEditable !== 'plaintext-only') {
      element.setAttribute('contenteditable', 'true');
    }

    element.style.outline = 'none';
    element.style.cursor = 'text';
    element.focus();

    var range = document.createRange();
    range.selectNodeContents(element);
    var selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);

    element.addEventListener('blur', onTextBlur);
    element.addEventListener('keydown', onTextKey);
  }

  function finishText(commit) {
    var state = editing;

    if (!state) {
      return;
    }

    editing = null;

    var element = state.element;
    var next = (element.textContent || '').replace(/\s+/g, ' ').trim();

    element.removeEventListener('blur', onTextBlur);
    element.removeEventListener('keydown', onTextKey);
    element.removeAttribute('contenteditable');
    element.style.outline = state.outline;
    element.style.cursor = state.cursor;

    // Put React's own text nodes back, showing the new text until the reload confirms it.
    element.replaceChildren.apply(element, state.nodes);

    var changed = commit && next && next !== state.text.replace(/\s+/g, ' ').trim();

    if (!changed) {
      restoreText(state);
      return;
    }

    state.nodes.forEach((node, index) => {
      node.data = index === 0 ? next : '';
    });

    pendingText = state;
    post({ type: 'DEVR_EDIT_TEXT_COMMIT', previous: state.text, next });
  }

  function restoreText(state) {
    state.nodes.forEach((node, index) => {
      node.data = state.originals[index];
    });
  }

  function onTextBlur() {
    finishText(true);
  }

  function onTextKey(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      finishText(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      finishText(false);
    }

    event.stopPropagation();
  }

  /* ---------- Events ---------- */

  function onMove(event) {
    var target = pick(event.target);

    if (target !== hovered) {
      hovered = target;
    }
  }

  function onLeave(event) {
    if (!event.relatedTarget) {
      hovered = null;
    }
  }

  function onClick(event) {
    if (editing && editing.element.contains(event.target)) {
      event.preventDefault();
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    var target = pick(event.target);

    if (target && target !== selected) {
      select(target);
    }
  }

  function onDoubleClick(event) {
    event.preventDefault();
    event.stopPropagation();

    var target = pick(event.target);

    if (target && target !== selected) {
      select(target);
    }

    startText();
  }

  function swallow(event) {
    if (editing && editing.element.contains(event.target)) {
      return;
    }

    // Links, buttons and forms stay still while editing.
    event.preventDefault();
    event.stopPropagation();
  }

  function onKey(event) {
    if (editing) {
      return;
    }

    var mod = event.metaKey || event.ctrlKey;
    var key = (event.key || '').toLowerCase();

    if (mod && key === 'z') {
      event.preventDefault();
      post({ type: 'DEVR_EDIT_KEY', action: event.shiftKey ? 'redo' : 'undo' });
    } else if (mod && key === 'y') {
      event.preventDefault();
      post({ type: 'DEVR_EDIT_KEY', action: 'redo' });
    } else if (key === 'escape' && selected) {
      event.preventDefault();
      selected = null;
      post({ type: 'DEVR_EDIT_KEY', action: 'deselect' });
    } else if (key === 'enter' && selected && textOnly(selected)) {
      event.preventDefault();
      startText();
    }
  }

  function setActive(next) {
    if (next === active) {
      return;
    }

    active = next;

    if (active) {
      ensureOverlay();
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseout', onLeave, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('dblclick', onDoubleClick, true);
      document.addEventListener('mousedown', swallow, true);
      document.addEventListener('submit', swallow, true);
      document.addEventListener('keydown', onKey, true);
      document.documentElement.style.cursor = 'default';
      observer = new MutationObserver((records) => {
        for (var index = 0; index < records.length; index++) {
          if (!overlay || !overlay.contains(records[index].target)) {
            scheduleRefresh();
            return;
          }
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      frame = raf(tick);
    } else {
      finishText(false);
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseout', onLeave, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('dblclick', onDoubleClick, true);
      document.removeEventListener('mousedown', swallow, true);
      document.removeEventListener('submit', swallow, true);
      document.removeEventListener('keydown', onKey, true);
      document.documentElement.style.cursor = '';

      if (observer) {
        observer.disconnect();
        observer = null;
      }

      if (frame) {
        cancelRaf(frame);
        frame = 0;
      }

      if (overlay) {
        overlay.remove();
        overlay = null;
      }

      hovered = null;
      selected = null;
    }
  }

  function reselect(loc, use, index) {
    chooseStamps();

    var attribute = loc ? LOC : use ? USE : null;

    if (!attribute) {
      return;
    }

    var value = loc || use;
    var all = document.querySelectorAll('[' + attribute + ']');
    var same = [];

    for (var position = 0; position < all.length; position++) {
      if (all[position].getAttribute(attribute) === value) {
        same.push(all[position]);
      }
    }

    var found = same[Math.min(index || 0, same.length - 1)];

    if (found) {
      selected = found;
      selected.__devrIndex = index || 0;
      selectLabel.textContent = found.tagName.toLowerCase();
      send('DEVR_EDIT_UPDATE');
    } else {
      post({ type: 'DEVR_EDIT_LOST' });
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || !event.data || typeof event.data.type !== 'string') {
      return;
    }

    var data = event.data;

    switch (data.type) {
      case 'INSPECTOR_ACTIVATE':
        setActive(Boolean(data.active));
        break;
      case 'DEVR_EDIT_DESELECT':
        finishText(false);
        selected = null;
        break;
      case 'DEVR_EDIT_PARENT':
        if (selected && active) {
          var parent = pick(selected.parentElement);

          if (parent) {
            select(parent);
          }
        }

        break;
      case 'DEVR_EDIT_START_TEXT':
        if (active) {
          startText();
        }

        break;
      case 'DEVR_EDIT_TEXT_RESULT':
        if (pendingText && !data.ok) {
          restoreText(pendingText);
        }

        pendingText = null;
        break;
      case 'DEVR_EDIT_RESELECT':
        if (active) {
          reselect(data.loc, data.use, data.index);
        }

        break;
    }
  });

  post({ type: 'INSPECTOR_READY' });
})();

/*
 * Devr app tester. On DEVR_TEST_RUN from the workbench it visits the
 * app's internal pages, clicks safe buttons, fills one form per page with
 * sample data and records what broke: uncaught errors, console errors, failed
 * requests (5xx or network) and blank pages. Progress survives full page loads
 * through sessionStorage. Results go back as DEVR_TEST_RESULT.
 */
(function () {
  if (window.__devrTester) {
    return;
  }

  window.__devrTester = true;

  var KEY = 'devr-app-test';
  var MAX_PAGES = 8;
  var MAX_CLICKS_PER_PAGE = 6;
  var SETTLE = 700;
  var UNSAFE =
    /(delete|remove|sign ?out|log ?out|reset|clear|destroy|pay|buy|checkout|purchase|unsubscribe|cancel account)/i;
  var captured = [];

  function remember(kind, message) {
    var text = String(message || '').slice(0, 300);

    if (!text) {
      return;
    }

    captured.push({ kind, message: text, path: location.pathname });
  }

  window.addEventListener('error', (event) => {
    remember('error', event.message || (event.error && event.error.message));
  });
  window.addEventListener('unhandledrejection', (event) => {
    var reason = event.reason;
    remember('error', (reason && reason.message) || String(reason));
  });

  var originalConsoleError = console.error;

  console.error = function () {
    try {
      var parts = [];

      for (var i = 0; i < arguments.length; i++) {
        var value = arguments[i];
        parts.push(value instanceof Error ? value.message : typeof value === 'string' ? value : '');
      }
      var message = parts.join(' ').trim();

      // React dev warnings are noise for this check.
      if (message && !/^Warning:/.test(message) && !/Download the React DevTools/.test(message)) {
        remember('console', message);
      }
    } catch (e) {}
    return originalConsoleError.apply(console, arguments);
  };

  if (window.fetch) {
    var originalFetch = window.fetch;

    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      return originalFetch.apply(this, arguments).then(
        (response) => {
          if (response.status >= 500) {
            remember('request', response.status + ' from ' + url);
          }

          return response;
        },
        (error) => {
          remember('request', 'Request failed: ' + url + ' (' + ((error && error.message) || 'network error') + ')');
          throw error;
        },
      );
    };
  }

  function load() {
    try {
      return JSON.parse(sessionStorage.getItem(KEY) || 'null');
    } catch (e) {
      return null;
    }
  }

  function save(state) {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function wait(ms) {
    return new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  function visible(element) {
    var rect = element.getBoundingClientRect();
    var style = getComputedStyle(element);

    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  }

  function label(element) {
    return (element.getAttribute('aria-label') || element.textContent || element.getAttribute('title') || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
  }

  function internalLinks() {
    var seen = {};
    var links = [];
    var anchors = document.querySelectorAll('a[href]');

    for (var i = 0; i < anchors.length; i++) {
      var anchor = anchors[i];
      var url;

      try {
        url = new URL(anchor.getAttribute('href'), location.href);
      } catch (e) {
        continue;
      }

      if (url.origin !== location.origin || anchor.target === '_blank' || UNSAFE.test(label(anchor))) {
        continue;
      }

      var path = url.pathname + url.hash;

      if (!seen[path]) {
        seen[path] = true;
        links.push(path);
      }
    }

    return links;
  }

  function sample(input) {
    var type = (input.getAttribute('type') || input.tagName).toLowerCase();
    var name = (input.getAttribute('name') || input.getAttribute('placeholder') || '').toLowerCase();

    if (type === 'email' || /mail/.test(name)) {
      return 'tester+' + Date.now() + '@example.com';
    }

    if (type === 'password') {
      return 'Devr-test-123';
    }

    if (type === 'number' || type === 'range') {
      return input.min || '3';
    }

    if (type === 'date') {
      return new Date().toISOString().slice(0, 10);
    }

    if (type === 'tel') {
      return '+15550100';
    }

    if (type === 'url') {
      return 'https://example.com';
    }

    return 'Test ' + (name || 'value');
  }

  function setValue(input, value) {
    var proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var setter = Object.getOwnPropertyDescriptor(proto, 'value');

    if (setter && setter.set) {
      setter.set.call(input, value);
    } else {
      input.value = value;
    }

    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function closeDialogs() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  async function testPage(state) {
    var page = { path: location.pathname + location.hash, title: document.title, clicks: 0, form: false, blank: false };
    await wait(SETTLE);

    // Blank means nothing at all to see: no text, no controls, no media.
    var text = (document.body && document.body.innerText) || '';
    var shown = Array.prototype.some.call(
      document.querySelectorAll('img, svg, canvas, video, iframe, input, button, select, textarea'),
      visible,
    );

    if (!text.trim() && !shown) {
      page.blank = true;
      remember('blank', 'The page ' + page.path + ' shows nothing');
    }

    var start = location.href;
    var buttons = Array.prototype.slice.call(document.querySelectorAll('button, [role="button"]')).filter((b) => {
      return visible(b) && !b.disabled && !UNSAFE.test(label(b)) && !(b.closest && b.closest('form'));
    });

    for (var i = 0; i < buttons.length && page.clicks < MAX_CLICKS_PER_PAGE; i++) {
      if (!document.contains(buttons[i])) {
        continue;
      }

      buttons[i].click();
      page.clicks++;
      await wait(400);
      closeDialogs();

      if (location.href !== start) {
        history.back();
        await wait(SETTLE);
      }
    }

    var form = Array.prototype.slice.call(document.querySelectorAll('form')).filter(visible)[0];

    if (form && !UNSAFE.test(form.textContent || '')) {
      var fields = form.querySelectorAll(
        'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea',
      );

      for (var f = 0; f < fields.length; f++) {
        if (!fields[f].disabled && !fields[f].readOnly) {
          setValue(fields[f], sample(fields[f]));
        }
      }
      var selects = form.querySelectorAll('select');

      for (var s = 0; s < selects.length; s++) {
        if (selects[s].options.length > 1) {
          selects[s].selectedIndex = 1;
          selects[s].dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      page.form = true;
      state.current = page;
      state.captured = state.captured.concat(captured.splice(0));
      save(state);

      if (form.requestSubmit) {
        form.requestSubmit();
      } else {
        form.submit();
      }

      await wait(1200);

      // Still here: the app handled the form without a page load.
      state.current = null;
      save(state);
    }

    return page;
  }

  async function run(state) {
    window.parent.postMessage({ type: 'DEVR_TEST_PROGRESS', pages: state.pages.length }, '*');

    if (state.current) {
      // A form submission reloaded the page; that page is done.
      state.pages.push(state.current);
      state.current = null;
    } else {
      var page = await testPage(state);
      state.pages.push(page);
    }

    state.captured = state.captured.concat(captured.splice(0));
    internalLinks().forEach((path) => {
      if (state.queue.indexOf(path) < 0 && state.done.indexOf(path) < 0) {
        state.queue.push(path);
      }
    });
    state.done.push(location.pathname + location.hash);

    var next = null;

    while (state.queue.length && !next) {
      var candidate = state.queue.shift();

      if (state.done.indexOf(candidate) < 0) {
        next = candidate;
      }
    }

    if (next && state.pages.length < MAX_PAGES) {
      save(state);
      var link = document.querySelector('a[href="' + next.replace(/"/g, '') + '"]');

      if (link) {
        link.click();
      } else {
        location.assign(next);
      }

      await wait(SETTLE);

      // Client-side routing keeps this script alive; a full load resumes on startup.
      if (load()) {
        return run(load());
      }

      return;
    }

    sessionStorage.removeItem(KEY);

    if (state.startPath && location.pathname + location.hash !== state.startPath) {
      history.pushState(null, '', state.startPath);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }

    var seen = {};
    var problems = state.captured.filter((problem) => {
      var key = problem.kind + problem.message;

      if (seen[key]) {
        return false;
      }

      seen[key] = true;

      return true;
    });

    window.parent.postMessage(
      {
        type: 'DEVR_TEST_RESULT',
        pages: state.pages,
        clicks: state.pages.reduce((sum, page) => {
          return sum + page.clicks;
        }, 0),
        forms: state.pages.filter((page) => {
          return page.form;
        }).length,
        problems: problems.slice(0, 20),
      },
      '*',
    );
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || !event.data || event.data.type !== 'DEVR_TEST_RUN') {
      return;
    }

    captured.length = 0;
    var path = location.pathname + location.hash;
    run({ pages: [], queue: [], done: [], captured: [], current: null, startPath: path });
  });

  var pending = load();

  // The QA frame shares this session's storage; only the visible preview resumes a click-through.
  if (pending && window.name !== 'devr-qa') {
    // Resume after a full page load during a test run.
    setTimeout(() => {
      run(load() || pending);
    }, 300);
  }
})();

/*
 * Blank page check: an app whose code fails to load (a missing file or
 * package, a broken import, a syntax error in a module) throws no uncaught
 * error, it just shows an empty page. Collect what went wrong and tell
 * Devr when the page is still empty a few seconds after loading.
 */
(function () {
  var problems = [];

  var note = function (text) {
    text = String(text || '').slice(0, 600);

    if (text && problems.indexOf(text) < 0 && problems.length < 12) {
      problems.push(text);
    }
  };

  var originalError = console.error;

  console.error = function () {
    try {
      note(
        Array.prototype.map
          .call(arguments, (part) => {
            return part && part.stack ? part.stack : typeof part === 'object' ? JSON.stringify(part) : String(part);
          })
          .join(' '),
      );
    } catch (e) {}
    return originalError.apply(console, arguments);
  };

  window.addEventListener(
    'error',
    (event) => {
      var target = event.target;

      if (target && target !== window && (target.src || target.href)) {
        note('Could not load ' + (target.tagName || 'file').toLowerCase() + ': ' + (target.src || target.href));
      } else if (event.message) {
        note(event.message);
      }
    },
    true,
  );

  function isBlank() {
    var body = document.body;

    if (!body) {
      return true;
    }

    if ((body.innerText || '').trim().length > 0) {
      return false;
    }

    if (body.querySelector('img,svg,canvas,video,iframe,input,button,textarea,select')) {
      return false;
    }

    // Vite's own error overlay already explains the problem.
    if (document.querySelector('vite-error-overlay')) {
      return false;
    }

    return true;
  }

  function check() {
    if (!isBlank()) {
      return;
    }

    window.parent.postMessage(
      { type: 'DEVR_BLANK_PAGE', path: location.pathname + location.search, problems: problems.slice() },
      '*',
    );
  }

  var started = function () {
    setTimeout(check, 6000);
  };

  if (document.readyState === 'complete') {
    started();
  } else {
    window.addEventListener('load', started);
  }
})();

/*
 * Devr QA agent. Studio's built-in tester opens the app in an invisible
 * frame named "devr-qa" and drives it with fixed commands (see
 * app/lib/team/qa-protocol.ts): open a path, read what is on screen, click by
 * accessible name, fill a field by its label, submit, read errors and failed
 * requests, measure the page width, switch to dark mode, check contrast.
 *
 * Safety: it runs only in the QA frame, answers only its parent window at the
 * Studio origin, accepts only the commands in HANDLERS with plain-value
 * arguments, never evaluates code from a message, and caps every wait.
 */
(function () {
  var QA_FRAME = 'devr-qa';
  var STUDIO_ORIGIN = '%%DEVR_STUDIO_ORIGIN%%';

  if (STUDIO_ORIGIN.indexOf('%%') === 0) {
    // Not injected by Studio: trust only the browser's record of who embeds this page.
    STUDIO_ORIGIN = (location.ancestorOrigins && location.ancestorOrigins.length && location.ancestorOrigins[0]) || '';
  }

  if (window.__devrQaAgent || window.name !== QA_FRAME || !STUDIO_ORIGIN || STUDIO_ORIGIN === 'null') {
    return;
  }

  window.__devrQaAgent = true;

  var MAX_WAIT = 12000;
  var MAX_ARGS = 8;
  var MAX_ARG_CHARS = 500;
  var log = { errors: [], console: [], failed: [], writes: [], storage: [], dialogs: [] };
  var inflight = 0;
  var addedScheme = false;

  function push(list, text) {
    text = String(text || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);

    if (text && list.length < 30 && list.indexOf(text) < 0) {
      list.push(text);
    }
  }

  function post(message) {
    try {
      window.parent.postMessage(message, STUDIO_ORIGIN);
    } catch (e) {}
  }

  // What went wrong while the checks ran.
  window.addEventListener('error', (event) => {
    var target = event.target;

    if (target && target !== window && (target.src || target.href)) {
      push(log.failed, 'Could not load ' + (target.src || target.href));
    } else {
      push(log.errors, event.message || (event.error && event.error.message));
    }
  }, true);

  window.addEventListener('unhandledrejection', (event) => {
    var reason = event.reason;
    push(log.errors, (reason && reason.message) || String(reason));
  });

  var consoleError = console.error;

  console.error = function () {
    try {
      var parts = [];

      for (var i = 0; i < arguments.length; i++) {
        var value = arguments[i];
        parts.push(value instanceof Error ? value.message : typeof value === 'string' ? value : '');
      }

      var message = parts.join(' ').trim();

      if (message && !/^Warning:/.test(message) && !/Download the React DevTools/.test(message)) {
        push(log.console, message);
      }
    } catch (e) {}
    return consoleError.apply(console, arguments);
  };

  function sameOrigin(url) {
    try {
      return new URL(url, location.href).origin === location.origin;
    } catch (e) {
      return false;
    }
  }

  function shortUrl(url) {
    try {
      var parsed = new URL(url, location.href);
      return parsed.origin === location.origin ? parsed.pathname + parsed.search : parsed.href;
    } catch (e) {
      return String(url);
    }
  }

  function noteResponse(method, url, status) {
    var label = method + ' ' + shortUrl(url);

    if (status === 0) {
      push(log.failed, label + ' failed (network error)');
    } else if (status >= 400) {
      push(log.failed, label + ' returned ' + status);
    }

    if (method !== 'GET' && method !== 'HEAD' && sameOrigin(url)) {
      push(log.writes, label + ' ' + status);
    }
  }

  if (window.fetch) {
    var originalFetch = window.fetch;

    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || String(input);
      var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      inflight++;

      return originalFetch.apply(this, arguments).then(
        (response) => {
          inflight--;
          noteResponse(method, url, response.status);

          return response;
        },
        (error) => {
          inflight--;
          noteResponse(method, url, 0);
          throw error;
        },
      );
    };
  }

  if (window.XMLHttpRequest) {
    var open = XMLHttpRequest.prototype.open;
    var send = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
      this.__qa = { method: String(method || 'GET').toUpperCase(), url: String(url) };
      return open.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function () {
      var xhr = this;
      var info = xhr.__qa;

      if (info) {
        inflight++;
        xhr.addEventListener('loadend', () => {
          inflight--;
          noteResponse(info.method, info.url, xhr.status);
        });
      }

      return send.apply(this, arguments);
    };
  }

  var SAVED_STORAGE = 'devr.qa.saved-storage';
  var setItem = window.Storage ? Storage.prototype.setItem : null;

  try {
    Storage.prototype.setItem = function (key) {
      if (this === window.localStorage) {
        push(log.storage, key);
      }

      return setItem.apply(this, arguments);
    };
  } catch (e) {}

  // Dialogs would block the page and the checks: accept them and note what they said.
  window.alert = function (message) {
    push(log.dialogs, 'alert: ' + message);
  };

  window.confirm = function (message) {
    push(log.dialogs, 'confirm: ' + message);
    return true;
  };

  window.prompt = function (message, value) {
    push(log.dialogs, 'prompt: ' + message);
    return value || 'Devr check';
  };

  function wait(ms) {
    return new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  function clean(text) {
    return String(text || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function visible(element) {
    if (!element || !element.getBoundingClientRect) {
      return false;
    }

    var rect = element.getBoundingClientRect();
    var style = getComputedStyle(element);

    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  }

  function bodyText() {
    var body = document.body;

    if (!body) {
      return '';
    }

    return typeof body.innerText === 'string' ? body.innerText : body.textContent || '';
  }

  function isBlank() {
    if (clean(bodyText())) {
      return false;
    }

    return !Array.prototype.some.call(
      document.querySelectorAll('img, svg, canvas, video, iframe, input, button, select, textarea'),
      visible,
    );
  }

  /* Wait until requests finish and the page stops changing (capped). */
  function settle(max) {
    var limit = Math.min(max || 2500, MAX_WAIT);
    var started = Date.now();
    var changed = Date.now();
    var observer = new MutationObserver(() => {
      changed = Date.now();
    });

    if (document.documentElement) {
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    }

    return new Promise((resolve) => {
      (function check() {
        var now = Date.now();

        if (now - started >= limit || (inflight <= 0 && now - changed >= 300)) {
          observer.disconnect();
          resolve();
        } else {
          setTimeout(check, 100);
        }
      })();
    });
  }

  function accessibleName(element) {
    var label = element.getAttribute('aria-label');

    if (clean(label)) {
      return clean(label);
    }

    var by = element.getAttribute('aria-labelledby');

    if (by) {
      var text = by
        .split(/\s+/)
        .map((id) => {
          var node = document.getElementById(id);
          return node ? node.textContent : '';
        })
        .join(' ');

      if (clean(text)) {
        return clean(text);
      }
    }

    var own = clean(element.innerText || element.textContent);

    if (own) {
      return own;
    }

    if (element.tagName === 'INPUT' && element.value) {
      return clean(element.value);
    }

    var image = element.querySelector && element.querySelector('img[alt], svg title');
    var alt = image ? image.getAttribute('alt') || image.textContent : '';

    return clean(element.getAttribute('title') || alt || '');
  }

  function names(value) {
    return String(value || '')
      .split('|')
      .map((name) => clean(name).toLowerCase())
      .filter(Boolean);
  }

  /* Best match by name: exact, then starts with, then contains. */
  function pick(elements, wanted, nameOf) {
    var list = elements.map((element) => {
      return { element, name: nameOf(element).toLowerCase() };
    });
    var tests = [
      (name, want) => name === want,
      (name, want) => name.indexOf(want) === 0,
      (name, want) => want.length > 1 && name.indexOf(want) >= 0,
    ];

    for (var t = 0; t < tests.length; t++) {
      for (var w = 0; w < wanted.length; w++) {
        for (var i = 0; i < list.length; i++) {
          if (list[i].name && tests[t](list[i].name, wanted[w])) {
            return list[i].element;
          }
        }
      }
    }

    return null;
  }

  var CLICKABLE =
    'button, a[href], [role="button"], [role="link"], [role="tab"], [role="menuitem"], input[type="submit"], input[type="button"], summary';

  function clickables(scope) {
    return Array.prototype.slice.call((scope || document).querySelectorAll(CLICKABLE)).filter((element) => {
      return visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true';
    });
  }

  /* The smallest visible element showing `text`. */
  function holderOf(text) {
    var want = clean(text).toLowerCase();
    var found = null;
    var all = document.body ? document.body.querySelectorAll('*') : [];

    for (var i = 0; i < all.length; i++) {
      var element = all[i];

      if (/^(SCRIPT|STYLE|NOSCRIPT)$/.test(element.tagName)) {
        continue;
      }

      var content = clean(element.innerText || element.textContent).toLowerCase();

      if (content.indexOf(want) >= 0 && visible(element)) {
        found = element; // Document order: later matches are deeper.
      }
    }

    return found;
  }

  function scopeNear(near, wanted) {
    var holder = holderOf(near);

    for (var level = 0; holder && level < 8; level++, holder = holder.parentElement) {
      var match = pick(clickables(holder), wanted, accessibleName);

      if (match) {
        return match;
      }
    }

    return null;
  }

  function notFound(message) {
    var error = new Error('NOT_FOUND: ' + message);
    error.notFound = true;
    throw error;
  }

  /* Where a form lives right now: an open dialog first, then the first visible form. */
  function formScope() {
    var dialogs = Array.prototype.slice
      .call(document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"]'))
      .filter(visible);

    if (dialogs.length) {
      return dialogs[dialogs.length - 1];
    }

    var forms = Array.prototype.slice.call(document.querySelectorAll('form')).filter(visible);

    return forms[0] || null;
  }

  var FIELD =
    'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=search]), textarea, select';

  function fields(scope) {
    return Array.prototype.slice.call((scope || document).querySelectorAll(FIELD)).filter((field) => {
      return visible(field) && !field.disabled && !field.readOnly;
    });
  }

  function fieldName(field) {
    var parts = [];

    if (field.labels) {
      for (var i = 0; i < field.labels.length; i++) {
        parts.push(field.labels[i].textContent);
      }
    }

    parts.push(field.getAttribute('aria-label'), field.getAttribute('placeholder'), field.getAttribute('name'));

    return clean(parts.filter(Boolean).join(' '));
  }

  function setValue(field, value) {
    if (field.tagName === 'SELECT') {
      var options = Array.prototype.slice.call(field.options);
      var match = options.filter((option) => clean(option.textContent).toLowerCase() === clean(value).toLowerCase())[0];
      var chosen = match || options.filter((option) => option.value && !option.disabled)[0] || options[0];

      if (chosen) {
        field.value = chosen.value;
      }
    } else {
      var proto = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var descriptor = Object.getOwnPropertyDescriptor(proto, 'value');

      field.focus && field.focus();

      if (descriptor && descriptor.set) {
        descriptor.set.call(field, value);
      } else {
        field.value = value;
      }

      field.dispatchEvent(new Event('input', { bubbles: true }));
    }

    field.dispatchEvent(new Event('change', { bubbles: true }));
    field.blur && field.blur();
  }

  function sample(field, text, index) {
    var type = (field.getAttribute('type') || field.tagName).toLowerCase();
    var hint = fieldName(field).toLowerCase();

    if (type === 'email' || /e-?mail/.test(hint)) {
      return 'qa+' + Date.now() + '@example.com';
    }

    if (type === 'password') {
      return 'Devr-check-123';
    }

    if (type === 'number' || type === 'range') {
      return field.min && Number(field.min) > 0 ? String(field.min) : '3';
    }

    if (type === 'date') {
      return new Date().toISOString().slice(0, 10);
    }

    if (type === 'datetime-local') {
      return new Date().toISOString().slice(0, 16);
    }

    if (type === 'time') {
      return '09:30';
    }

    if (type === 'tel') {
      return '+15550100';
    }

    if (type === 'url') {
      return 'https://example.com';
    }

    if (type === 'color') {
      return '#336699';
    }

    return index === 0 ? text : text + ' details';
  }

  function describe(element) {
    var name = element.tagName.toLowerCase();
    var className = typeof element.className === 'string' ? element.className.trim().split(/\s+/).slice(0, 2).join('.') : '';

    return (name + (element.id ? '#' + element.id : '') + (className ? '.' + className : '')).slice(0, 80) +
      (clean(element.innerText).slice(0, 40) ? ' "' + clean(element.innerText).slice(0, 40) + '"' : '');
  }

  function luminance(rgb) {
    var values = rgb.map((value) => {
      value /= 255;
      return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
    });

    return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
  }

  function parseColor(value) {
    var match = String(value).match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/);
    return match ? { rgb: [Number(match[1]), Number(match[2]), Number(match[3])], alpha: match[4] === undefined ? 1 : Number(match[4]) } : null;
  }

  function backgroundOf(element) {
    for (var node = element; node && node.nodeType === 1; node = node.parentElement) {
      var style = getComputedStyle(node);

      if (style.backgroundImage && style.backgroundImage !== 'none') {
        return null; // An image or gradient: can't judge.
      }

      var color = parseColor(style.backgroundColor);

      if (color && color.alpha > 0.9) {
        return color.rgb;
      }
    }

    return getComputedStyle(document.documentElement).colorScheme.indexOf('dark') >= 0 ? [18, 18, 18] : [255, 255, 255];
  }

  function ratio(a, b) {
    var x = luminance(a);
    var y = luminance(b);

    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }

  var HANDLERS = {
    ping: async (args) => {
      if (args.settle) {
        var until = Date.now() + Math.min(Number(args.timeoutMs) || 6000, MAX_WAIT);

        while (isBlank() && Date.now() < until) {
          await wait(150);
        }

        await settle(Math.max(500, until - Date.now()));
      }

      return { path: location.pathname + location.search + location.hash, title: document.title };
    },

    snapshot: async () => {
      return {
        path: location.pathname + location.search + location.hash,
        title: document.title,
        blank: isBlank(),
        text: clean(bodyText()).slice(0, 1500),
        headings: Array.prototype.slice
          .call(document.querySelectorAll('h1, h2, h3'))
          .filter(visible)
          .slice(0, 12)
          .map((heading) => clean(heading.textContent).slice(0, 80)),
        buttons: clickables()
          .slice(0, 30)
          .map((element) => accessibleName(element).slice(0, 60))
          .filter(Boolean),
        fields: fields()
          .slice(0, 20)
          .map((field) => fieldName(field).slice(0, 60)),
        forms: document.querySelectorAll('form').length,
      };
    },

    findText: async (args) => {
      var want = clean(args.text).toLowerCase();
      var until = Date.now() + Math.min(Number(args.timeoutMs) || 4000, MAX_WAIT);

      if (!want) {
        throw new Error('findText needs text');
      }

      for (;;) {
        var haystack = clean(bodyText()).toLowerCase();
        var found = haystack.indexOf(want) >= 0;

        if (found !== Boolean(args.absent) || Date.now() >= until) {
          return { found, count: found ? haystack.split(want).length - 1 : 0 };
        }

        await wait(150);
      }
    },

    click: async (args) => {
      var wanted = names(args.name);
      var target = args.near ? scopeNear(args.near, wanted) : pick(clickables(), wanted, accessibleName);

      if (!target) {
        notFound('no button or link named "' + args.name + '"' + (args.near ? ' next to "' + args.near + '"' : ''));
      }

      var name = accessibleName(target);
      target.scrollIntoView && target.scrollIntoView({ block: 'center' });
      target.click();
      await settle(2500);

      return { clicked: name.slice(0, 80), path: location.pathname + location.hash };
    },

    fill: async (args) => {
      var field = pick(fields(), names(args.label), fieldName);

      if (!field) {
        notFound('no field labelled "' + args.label + '"');
      }

      setValue(field, String(args.value || ''));
      await settle(800);

      return { filled: fieldName(field).slice(0, 80) };
    },

    fillForm: async (args) => {
      var scope = formScope();
      var list = fields(scope);

      if (!list.length) {
        notFound('no form to fill in');
      }

      var text = String(args.value || 'Devr check');
      var textIndex = 0;

      list.forEach((field) => {
        var type = (field.getAttribute('type') || 'text').toLowerCase();
        var textual = field.tagName === 'TEXTAREA' || type === 'text' || (!field.getAttribute('type') && field.tagName === 'INPUT');
        setValue(field, field.tagName === 'SELECT' ? '' : sample(field, text, textual ? textIndex++ : 1));
      });
      await settle(800);

      return { filled: list.map((field) => fieldName(field).slice(0, 40) || field.tagName.toLowerCase()) };
    },

    submit: async () => {
      var scope = formScope();
      var form = scope && (scope.tagName === 'FORM' ? scope : scope.querySelector('form'));

      if (form) {
        var submitter = form.querySelector('button[type=submit], input[type=submit], button:not([type])');

        if (submitter && visible(submitter) && !submitter.disabled) {
          submitter.click();
        } else if (form.requestSubmit) {
          form.requestSubmit();
        } else {
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }

        await settle(3000);

        return { submitted: 'form' };
      }

      var buttons = scope ? clickables(scope) : [];
      var last = buttons[buttons.length - 1];

      if (!last) {
        notFound('no form to submit');
      }

      last.click();
      await settle(3000);

      return { submitted: accessibleName(last).slice(0, 60) };
    },

    validation: async () => {
      var scope = formScope();
      var list = fields(scope);

      if (!list.length) {
        notFound('no form to try');
      }

      list.forEach((field) => {
        if (field.tagName !== 'SELECT') {
          setValue(field, '');
        }
      });

      var form = scope && (scope.tagName === 'FORM' ? scope : scope.querySelector('form'));
      var invalid = list.filter((field) => field.willValidate && !field.checkValidity()).length;
      var disabledSubmit = Boolean(scope && scope.querySelector('button[type=submit]:disabled, input[type=submit]:disabled'));

      if (form && invalid === 0 && !disabledSubmit) {
        if (form.requestSubmit) {
          form.requestSubmit();
        } else {
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }

        await settle(1500);
      }

      var ariaInvalid = document.querySelectorAll('[aria-invalid="true"]').length;
      var alerts = Array.prototype.slice
        .call(document.querySelectorAll('[role="alert"], [aria-live="assertive"], .error, .text-red-500, .text-red-600, .text-destructive'))
        .filter(visible)
        .map((element) => clean(element.textContent).slice(0, 80))
        .filter(Boolean)
        .slice(0, 5);

      return { hasForm: true, invalid, ariaInvalid, disabledSubmit, alerts };
    },

    diagnostics: async (args) => {
      var result = JSON.parse(JSON.stringify(log));

      if (args.reset) {
        Object.keys(log).forEach((key) => {
          log[key] = [];
        });
      }

      return result;
    },

    layout: async () => {
      var root = document.documentElement;
      var width = window.innerWidth || root.clientWidth;
      var scrollWidth = Math.max(root.scrollWidth, document.body ? document.body.scrollWidth : 0);
      var wide = [];

      if (scrollWidth > width + 1 && document.body) {
        var all = document.body.querySelectorAll('*');

        for (var i = 0; i < all.length && wide.length < 4; i++) {
          var rect = all[i].getBoundingClientRect();

          if (rect.right > width + 1 && rect.width > 0 && visible(all[i]) && !(all[i].parentElement && all[i].parentElement.getBoundingClientRect().right > width + 1)) {
            wide.push(describe(all[i]) + ' is ' + Math.round(rect.width) + 'px wide');
          }
        }
      }

      return { scrollWidth, viewportWidth: width, wide };
    },

    request: async (args) => {
      var path = String(args.path || '');

      if (path.charAt(0) !== '/' || path.charAt(1) === '/' || path.charAt(1) === '\\') {
        throw new Error('request takes a path on this site');
      }

      var controller = window.AbortController ? new AbortController() : null;
      var timer = setTimeout(() => {
        controller && controller.abort();
      }, Math.min(Number(args.timeoutMs) || 5000, MAX_WAIT));

      try {
        var response = await originalFetch(path, { method: 'GET', credentials: 'same-origin', signal: controller ? controller.signal : undefined });
        var body = await response.text();

        return { status: response.status, body: clean(body).slice(0, 300) };
      } catch (error) {
        return { status: 0, body: (error && error.message) || 'network error' };
      } finally {
        clearTimeout(timer);
      }
    },

    scheme: async (args) => {
      var root = document.documentElement;

      if (args.scheme === 'dark') {
        addedScheme = !root.classList.contains('dark');
        root.classList.add('dark');
        root.setAttribute('data-theme', 'dark');
        root.style.colorScheme = 'dark';
      } else {
        if (addedScheme) {
          root.classList.remove('dark');
        }

        root.removeAttribute('data-theme');
        root.style.colorScheme = '';
        addedScheme = false;
      }

      await settle(800);

      return { scheme: args.scheme === 'dark' ? 'dark' : 'light' };
    },

    contrast: async () => {
      var checked = 0;
      var low = [];
      var all = document.body ? document.body.querySelectorAll('*') : [];

      for (var i = 0; i < all.length && checked < 80; i++) {
        var element = all[i];
        var own = '';

        for (var c = 0; c < element.childNodes.length; c++) {
          if (element.childNodes[c].nodeType === 3) {
            own += element.childNodes[c].textContent;
          }
        }

        own = clean(own);

        if (!own || !visible(element) || element.closest('[disabled], [aria-disabled="true"]') || /^(SCRIPT|STYLE|OPTION)$/.test(element.tagName)) {
          continue;
        }

        var color = parseColor(getComputedStyle(element).color);
        var background = backgroundOf(element);

        if (!color || !background || color.alpha < 0.5) {
          continue;
        }

        checked++;

        var value = ratio(color.rgb, background);

        if (value < 3) {
          low.push({ text: own.slice(0, 50), ratio: Math.round(value * 10) / 10 });
        }
      }

      return { checked, low: low.slice(0, 6), lowCount: low.length };
    },

    navigate: async (args) => {
      var path = String(args.path || '/');

      if (path.charAt(0) !== '/' || path.charAt(1) === '/') {
        throw new Error('navigate takes a path on this site');
      }

      history.pushState(null, '', path);
      window.dispatchEvent(new PopStateEvent('popstate'));
      await settle(2500);

      return { path: location.pathname + location.search + location.hash, blank: isBlank() };
    },

    /*
     * Answers first, then reloads this exact address (hash routes included).
     * This page can't answer anything after that: Studio waits for the new
     * page's DEVR_QA_READY instead.
     */
    reload: async () => {
      setTimeout(() => {
        location.reload();
      }, 50);

      return { path: location.pathname + location.search + location.hash };
    },

    /*
     * The checks share this browser storage with the preview the person
     * uses (their sign-in, their settings). "save" keeps a copy before the
     * checks, "restore" puts it back exactly afterwards. A copy left by a run
     * that never finished is put back before a new one is taken.
     */
    storage: async (args) => {
      var store = window.localStorage;
      var raw = store.getItem(SAVED_STORAGE);

      function putBack(saved) {
        var keys = [];

        for (var i = 0; i < store.length; i++) {
          keys.push(store.key(i));
        }

        keys.forEach((key) => {
          if (key !== SAVED_STORAGE && !Object.prototype.hasOwnProperty.call(saved, key)) {
            store.removeItem(key);
          }
        });

        Object.keys(saved).forEach((key) => {
          if (store.getItem(key) !== saved[key]) {
            setItem.call(store, key, saved[key]);
          }
        });

        store.removeItem(SAVED_STORAGE);

        return Object.keys(saved).length;
      }

      if (args.op === 'save') {
        if (raw !== null) {
          putBack(JSON.parse(raw));
        }

        var copy = {};

        for (var i = 0; i < store.length; i++) {
          var key = store.key(i);

          if (key !== SAVED_STORAGE) {
            copy[key] = store.getItem(key);
          }
        }

        // The original setItem: this copy is not the app saving anything.
        setItem.call(store, SAVED_STORAGE, JSON.stringify(copy));

        return { saved: Object.keys(copy).length };
      }

      if (args.op === 'restore') {
        if (raw === null) {
          notFound('no saved storage to put back');
        }

        return { restored: putBack(JSON.parse(raw)) };
      }

      throw new Error('storage takes op "save" or "restore"');
    },
  };

  /* Only well-formed commands from the list above, with plain-value arguments. */
  function validate(data) {
    if (!data || typeof data !== 'object' || data.type !== 'DEVR_QA') {
      return null;
    }

    if (typeof data.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(data.id)) {
      return null;
    }

    if (typeof data.cmd !== 'string' || !Object.prototype.hasOwnProperty.call(HANDLERS, data.cmd)) {
      return null;
    }

    var args = data.args === undefined || data.args === null ? {} : data.args;

    if (typeof args !== 'object' || Array.isArray(args)) {
      return null;
    }

    var keys = Object.keys(args);

    if (keys.length > MAX_ARGS) {
      return null;
    }

    var clean = {};

    for (var i = 0; i < keys.length; i++) {
      var value = args[keys[i]];
      var kind = typeof value;

      if (!/^[a-zA-Z]{1,24}$/.test(keys[i])) {
        return null;
      }

      if (kind === 'string' ? value.length > MAX_ARG_CHARS : kind === 'number' ? !isFinite(value) : kind !== 'boolean') {
        return null;
      }

      clean[keys[i]] = value;
    }

    return { id: data.id, cmd: data.cmd, args: clean };
  }

  function run(command) {
    var cap = Math.min(Number(command.args.timeoutMs) || 6000, MAX_WAIT) + 3000;
    var timer;

    Promise.race([
      HANDLERS[command.cmd](command.args),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('TIMEOUT: ' + command.cmd + ' took too long'));
        }, cap);
      }),
    ]).then(
      (data) => {
        clearTimeout(timer);
        post({ type: 'DEVR_QA_REPLY', id: command.id, ok: true, data });
      },
      (error) => {
        clearTimeout(timer);
        post({ type: 'DEVR_QA_REPLY', id: command.id, ok: false, error: String((error && error.message) || error).slice(0, 500) });
      },
    );
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== STUDIO_ORIGIN) {
      return;
    }

    var command = validate(event.data);

    if (command) {
      run(command);
    }
  });

  // Every page load announces itself, including a page restored from the back/forward cache.
  function announce() {
    post({ type: 'DEVR_QA_READY', path: location.pathname + location.search + location.hash });
  }

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      announce();
    }
  });

  announce();
})();
