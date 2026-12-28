// The select owns the value, available choices and existing change handlers.
const pickers = new WeakMap();

export function syncAudioChoice(select) {
  if (!select.showPopover) return select;
  if (!pickers.has(select)) pickers.set(select, createPicker(select));
  return pickers.get(select)();
}

function createPicker(select) {
  const trigger = document.createElement('button');
  const list = document.createElement('div');
  const label = select.labels[0];
  label.id = select.id + '-label';
  trigger.id = select.id + '-trigger';
  trigger.type = 'button';
  trigger.className = 'audio-choice';
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-labelledby', label.id);
  if (select.hasAttribute('aria-describedby')) trigger.setAttribute('aria-describedby', select.getAttribute('aria-describedby'));
  label.htmlFor = trigger.id;
  list.id = select.id + '-options';
  list.className = 'audio-choices';
  list.popover = 'auto';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-labelledby', label.id);
  trigger.setAttribute('aria-controls', list.id);
  trigger.popoverTargetElement = list;
  select.hidden = true;
  select.after(trigger, list);

  let active;
  let listeners;
  const open = () => list.matches(':popover-open');
  function highlight(row) {
    if (!row || row.getAttribute('aria-disabled') === 'true') return;
    active?.removeAttribute('data-active');
    active = row;
    row.setAttribute('data-active', '');
    trigger.setAttribute('aria-activedescendant', row.id);
    if (open()) row.scrollIntoView({ block: 'nearest' });
  }

  function place() {
    const rect = trigger.getBoundingClientRect();
    const edge = 10;
    list.style.minWidth = Math.max(196, rect.width) + 'px';
    const above = rect.top - edge * 2;
    const below = innerHeight - rect.bottom - edge * 2;
    const up = below < list.scrollHeight + 2 && above > below;
    list.style.maxHeight = Math.max(0, up ? above : below) + 'px';
    list.style.left = Math.max(edge, Math.min(rect.right - list.offsetWidth, innerWidth - list.offsetWidth - edge)) + 'px';
    list.style.top = (up ? rect.top - edge - list.offsetHeight : rect.bottom + edge) + 'px';
    list.style.transformOrigin = up ? 'right bottom' : 'right top';
  }

  function renderOptions() {
    list.replaceChildren(...Array.from(select.options, (option, index) => {
      const row = document.createElement('div');
      row.id = list.id + '-' + index;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(option.selected));
      row.setAttribute('aria-disabled', String(option.disabled));
      row.textContent = option.label;
      return row;
    }));
    active = null;
    highlight(list.querySelector('[aria-selected=true][aria-disabled=false]') || list.querySelector('[aria-disabled=false]'));
  }

  list.addEventListener('beforetoggle', event => {
    const opening = event.newState === 'open';
    trigger.setAttribute('aria-expanded', String(opening));
    if (!opening) {
      listeners?.abort();
      trigger.removeAttribute('aria-activedescendant');
      return;
    }
    trigger.focus({ preventScroll: true });
    renderOptions();
    listeners = new AbortController();
    const { signal } = listeners;
    requestAnimationFrame(() => {
      if (!open()) return;
      place();
      active?.scrollIntoView({ block: 'nearest' });
      window.addEventListener('resize', place, { signal });
      document.addEventListener('scroll', event => {
        if (event.target !== list && open()) list.hidePopover();
      }, { capture: true, signal });
    });
  });

  function choose(row) {
    const index = [...list.children].indexOf(row);
    if (index < 0 || select.options[index].disabled) return;
    list.hidePopover();
    trigger.focus({ preventScroll: true });
    if (select.selectedIndex === index) return;
    select.selectedIndex = index;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    syncAudioChoice(select);
  }

  list.addEventListener('mousedown', event => event.preventDefault());
  list.addEventListener('click', event => choose(event.target.closest('[role=option]')));
  trigger.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Tab') {
      if (open()) list.hidePopover();
      return;
    }
    const move = ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key);
    if (!move && !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    if (!open()) {
      trigger.click();
    } else if (!move) {
      choose(active);
    } else {
      const rows = [...list.querySelectorAll('[aria-disabled=false]')];
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const index = rows.indexOf(active);
      highlight(event.key === 'Home' ? rows[0] : event.key === 'End' ? rows.at(-1)
        : rows[Math.max(0, Math.min(index + step, rows.length - 1))]);
    }
  });

  let lastOption;
  return () => {
    const option = select.selectedOptions[0];
    if (option !== lastOption) {
      lastOption = option;
      trigger.textContent = option?.label || '';
      if (open()) {
        renderOptions();
        place();
      }
    }
    if (trigger.title !== select.title) trigger.title = select.title;
    return trigger;
  };
}
