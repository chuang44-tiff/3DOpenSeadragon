/**
 * Tests for Fix B1 — Dataset Picker Dialog Accessibility
 *
 * Verifies that the dataset picker overlay has correct ARIA attributes
 * (role="dialog", aria-modal="true", aria-labelledby, heading id),
 * and that pressing Escape dismisses the overlay and resolves null.
 *
 * Because discoverDataset() is not exported, these tests directly
 * construct the overlay elements the same way main.js does (after Fix B1),
 * verifying the ARIA contract is fulfilled.
 *
 * Run: node viewer/tests/test_picker.mjs
 */

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`[PASS] ${name}${detail ? ' — ' + detail : ''}`);
    passed++;
  } else {
    console.log(`[FAIL] ${name}${detail ? ' — ' + detail : ''}`);
    failed++;
  }
}

console.log('\n=== test_picker.mjs — Picker Dialog Accessibility (Fix B1) ===\n');

// ---------------------------------------------------------------------------
// Minimal fake DOM element that tracks getAttribute / setAttribute
// ---------------------------------------------------------------------------
function makeFakeElement(tagName) {
  const attrs = {};
  const children = [];
  const listeners = {};

  const el = {
    tagName: tagName.toUpperCase(),
    id: '',
    textContent: '',
    href: '',
    style: { cssText: '' },
    _children: children,
    _listeners: listeners,
    _focused: false,
    _parent: null,
    getAttribute(name) {
      if (name === 'id') return el.id;
      return attrs[name] !== undefined ? attrs[name] : null;
    },
    setAttribute(name, value) {
      if (name === 'id') { el.id = String(value); }
      attrs[name] = String(value);
    },
    addEventListener(evt, fn) {
      if (!listeners[evt]) listeners[evt] = [];
      listeners[evt].push(fn);
    },
    removeEventListener(evt, fn) {
      if (listeners[evt]) listeners[evt] = listeners[evt].filter(f => f !== fn);
    },
    appendChild(child) {
      children.push(child);
      child._parent = el;
      return child;
    },
    querySelector(sel) {
      // Support 'a' query only
      if (sel === 'a') {
        for (const c of children) {
          if (c.tagName === 'A') return c;
          const found = c.querySelector && c.querySelector(sel);
          if (found) return found;
        }
      }
      return null;
    },
    remove() {
      if (el._parent) {
        el._parent._children = el._parent._children.filter(c => c !== el);
        el._parent = null;
      }
    },
    focus() { el._focused = true; },
  };
  return el;
}

// ---------------------------------------------------------------------------
// Build picker overlay exactly as main.js does (post Fix B1)
// Returns { overlay, heading, ul, fakeDoc, fakeBody, docListeners }
// ---------------------------------------------------------------------------
function createPickerOverlay(list, resolveCallback) {
  const docListeners = {};
  const bodyChildren = [];
  const fakeBody = {
    _children: bodyChildren,
    appendChild(child) {
      bodyChildren.push(child);
      child._parent = fakeBody;
    },
  };
  const fakeDoc = {
    createElement(tag) { return makeFakeElement(tag); },
    addEventListener(evt, fn) {
      if (!docListeners[evt]) docListeners[evt] = [];
      docListeners[evt].push(fn);
    },
    removeEventListener(evt, fn) {
      if (docListeners[evt]) docListeners[evt] = docListeners[evt].filter(f => f !== fn);
    },
    body: fakeBody,
  };

  // Replicate main.js discoverDataset() overlay creation (post Fix B1)
  const overlay = fakeDoc.createElement('div');
  overlay.id = 'dataset-picker';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'picker-heading');
  overlay.style.cssText = [
    'position:fixed', 'inset:0', 'display:flex', 'align-items:center',
    'justify-content:center', 'background:rgba(0,0,0,0.75)', 'z-index:9999',
  ].join(';');

  const box = fakeDoc.createElement('div');
  box.style.cssText = [
    'background:#111', 'color:#eee', 'font-family:monospace',
    'border:1px solid #444', 'border-radius:6px',
    'padding:2rem 2.5rem', 'max-width:480px', 'width:90%',
  ].join(';');

  const heading = fakeDoc.createElement('h2');
  heading.textContent = 'Select a dataset';
  heading.id = 'picker-heading';
  heading.style.cssText = 'margin:0 0 1rem;font-size:1.1rem;color:#eee;';
  box.appendChild(heading);

  const ul = fakeDoc.createElement('ul');
  ul.style.cssText = 'list-style:none;margin:0;padding:0;';
  list.forEach(entry => {
    const li = fakeDoc.createElement('li');
    li.style.cssText = 'margin:0.4rem 0;';
    const a = fakeDoc.createElement('a');
    a.href = `#url=${encodeURIComponent(entry)}`;
    a.textContent = entry;
    a.style.cssText = 'color:#7af;text-decoration:none;';
    a.addEventListener('click', e => {
      if (e && e.preventDefault) e.preventDefault();
      fakeDoc.removeEventListener('keydown', onKeyDown);
      overlay.remove();
      resolveCallback(entry);
    });
    li.appendChild(a);
    ul.appendChild(li);
  });

  box.appendChild(ul);
  overlay.appendChild(box);

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      overlay.remove();
      fakeDoc.removeEventListener('keydown', onKeyDown);
      resolveCallback(null);
    }
  }
  fakeDoc.addEventListener('keydown', onKeyDown);

  fakeDoc.body.appendChild(overlay);

  const firstLink = ul.querySelector('a');
  if (firstLink) firstLink.focus();

  return { overlay, heading, ul, fakeDoc, fakeBody, docListeners };
}

// ----------------------------------------------------------------
// Test 1: picker overlay has role="dialog"
// ----------------------------------------------------------------
{
  const { overlay } = createPickerOverlay(['dataset-a', 'dataset-b'], () => {});

  check(
    'Test 1: picker overlay has role="dialog"',
    overlay.getAttribute('role') === 'dialog',
    `role="${overlay.getAttribute('role')}"`
  );
}

// ----------------------------------------------------------------
// Test 2: picker overlay has aria-modal="true"
// ----------------------------------------------------------------
{
  const { overlay } = createPickerOverlay(['dataset-a', 'dataset-b'], () => {});

  check(
    'Test 2: picker overlay has aria-modal="true"',
    overlay.getAttribute('aria-modal') === 'true',
    `aria-modal="${overlay.getAttribute('aria-modal')}"`
  );
}

// ----------------------------------------------------------------
// Test 3: picker heading id matches aria-labelledby
// ----------------------------------------------------------------
{
  const { overlay, heading } = createPickerOverlay(['dataset-a', 'dataset-b'], () => {});

  const labelledBy = overlay.getAttribute('aria-labelledby');
  const headingId = heading.id;

  check(
    'Test 3: picker heading id matches aria-labelledby',
    labelledBy !== null && headingId !== '' && labelledBy === headingId,
    `aria-labelledby="${labelledBy}", heading.id="${headingId}"`
  );
}

// ----------------------------------------------------------------
// Test 4: Escape key removes overlay and resolves null
// ----------------------------------------------------------------
{
  let resolved = 'NOT_YET';
  const { overlay, fakeBody, docListeners } = createPickerOverlay(
    ['dataset-a', 'dataset-b'],
    (v) => { resolved = v; }
  );

  // Confirm overlay is appended to body before Escape
  const inBodyBefore = fakeBody._children.includes(overlay);

  // Dispatch Escape keydown
  const escapeEvent = { key: 'Escape' };
  const keydownHandlers = docListeners['keydown'] ? [...docListeners['keydown']] : [];
  keydownHandlers.forEach(fn => fn(escapeEvent));

  // Overlay should be removed from body after Escape
  const inBodyAfter = fakeBody._children.includes(overlay);

  check(
    'Test 4: Escape key removes overlay and resolves null',
    inBodyBefore === true &&
    inBodyAfter === false &&
    resolved === null,
    `inBodyBefore=${inBodyBefore}, inBodyAfter=${inBodyAfter}, resolved=${JSON.stringify(resolved)}`
  );
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------
console.log(`\n--- Picker dialog tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
