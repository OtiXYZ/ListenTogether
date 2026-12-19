import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Checkbox } from '../liquid-glass/controls/Checkbox';
import { RangeSlider } from '../liquid-glass/controls/RangeSlider';
import { Switch } from '../liquid-glass/controls/Switch';
import { disposeGlassEngine, getGlassEngine } from '../liquid-glass/engine';
import { disposeGlassRuntime } from '../liquid-glass/controls/glass/runtime';
import { GlassLayer, type GlassLayerProps, type GlassOptics } from '../liquid-glass/glass-layer';
import { GlassLens } from '../liquid-glass/glass-lens';
import { GlassMenu, GlassMenuContent, GlassMenuItem, GlassMenuTrigger } from '../liquid-glass/glass-menu';

const actions = 'button, a[href], summary, [role="button"], [role="menuitem"], [role="tab"]';
const fields = 'input:not([type="hidden"]), select, textarea';
const docks = '.ms-mini, .ms-tabs, .lp-transport, .tg-mini-transport, .tg-queue-modes';
const panels = 'dialog:not(.lyrics-page, .ms-profile-dialog, .playback-settings-screen), #toast';
const segments = '.search-scope-tabs[role="tablist"]';
const menus = '[data-tp-track-menu]';
const shelfButton = '.tg-album-shelf .listening-track-play';
const candidates = [actions, fields, docks, panels, segments, menus].join(', ');
const managed = 'tongpin-glass-pane, tongpin-glass-widget, tongpin-glass-menu, .tg-track-menu-popup';

// The pane clips the shadow. Avoid reserving a large invisible strip for
// tall surfaces such as the full-height search dialog.
const fieldOptics: GlassOptics = {
  bendMode: 'radial', bendDepth: 0.7, bendCurve: 12, dispersion: 0,
  light: 0.35, rim: 0.8, reflection: 0.1, shadow: 0,
  cursorLight: false, frostMix: 0.7, saturation: 1.12,
};
// Keep the original shadow extent on small controls. In Android WebView
// the smaller canvases caused synchronous pixel readbacks during paint
// when song actions appeared together, even with the same visible bounds.
const actionOptics: GlassOptics = {
  light: 0.76, rim: 0.76, rimWidth: 0.7, fresnel: 0.42, bevel: 0.6,
  reflection: 0.24, inner: 0.2, caustic: 0.18, shadow: 0.14,
};
const artworkOptics: GlassOptics = {
  bendMode: 'bezel', bendDepth: 0.62, refraction: 1.8, dispersion: 0.2,
  tintColor: '#17212e', borderColor: '#ffffff', borderAlpha: 0.35, rimShine: 0.58,
  light: 0.55, saturation: 1.15, mirror: 0.35, shadow: 0.18,
  dark: { tint: 0.61, borderAlpha: 0.32 },
};
const heroOptics: GlassOptics = {
  ...artworkOptics, tintColor: '#617587', borderAlpha: 0.44, rimShine: 0.69,
  dark: { tint: 0.28, borderAlpha: 0.44 },
};
const dockOptics: GlassOptics = {
  bendMode: 'bezel', bendDepth: 0.43, refraction: 1.4, dispersion: 0.08,
  borderColor: '#ffffff', borderAlpha: 0.55, rimShine: 0.32,
  frostMix: 0.74, frostEdge: 0.7, saturation: 1.15, light: 0.39,
  mirror: 0.22, cursorLight: false, shadow: 0.08,
  dark: { tint: 0.42, tintColor: '#181a21', borderAlpha: 0.27 },
};
const playerOptics: GlassOptics = {
  ...dockOptics, borderAlpha: 0.2,
  dark: { borderAlpha: 0.2 },
};
const playerActionOptics: GlassOptics = {
  ...playerOptics, bendDepth: 0.56, refraction: 1.65, frostMix: 0.42,
  rimShine: 0.48, borderAlpha: 0.32, dark: { borderAlpha: 0.28 },
};

type Kind = 'action' | 'link' | 'field' | 'range' | 'switch' | 'check' | 'choice' | 'panel' | 'dock' | 'segments' | 'menu';
type Control = {
  id: string;
  original: HTMLElement;
  owner: HTMLElement;
  kind: Kind;
  widget?: HTMLInputElement;
  pane?: HTMLElement;
  visible: boolean;
};

function classify(element: HTMLElement): Kind {
  if (element.matches(menus)) return 'menu';
  if (element.matches(segments)) return 'segments';
  if (element.matches(docks)) return 'dock';
  if (element.matches(panels)) return 'panel';
  if (element instanceof HTMLInputElement) {
    if (element.type === 'range') return 'range';
    if (element.type === 'checkbox' || element.type === 'radio') {
      const style = getComputedStyle(element);
      if (element.nextElementSibling?.matches('.ms-switch-track')) return 'switch';
      if (style.display === 'none' || (style.position === 'absolute' && style.opacity === '0')) return 'choice';
      return element.getAttribute('role') === 'switch' ? 'switch' : 'check';
    }
    if (/^(button|submit|reset|image)$/.test(element.type)) return 'action';
  }
  if (element.matches(fields)) return 'field';
  if (element.matches('a:not(.button):not(.icon-button):not([role="button"]), .text-button, .ms-text-button, .pa-text-button')) return 'link';
  return 'action';
}

function surfaceProps({ owner, kind }: Control): GlassLayerProps {
  if (owner.matches(shelfButton)) {
    return { material: 'clear', tint: 0.61, optics: artworkOptics, backdrop: '.listening-art', swell: false };
  }
  if (owner.matches('.tg-feature-play')) {
    return {
      material: 'clear', tint: 0.28, optics: heroOptics, backdrop: '.tg-home-feature',
      except: '.tg-feature-backdrop, .tg-feature-copy, .tg-feature-art', swell: true,
    };
  }
  if (owner.matches('.ms-mini, .compact-music-ui .ms-tabs')) {
    // Refract the dock's own background without sampling scrolled text or sibling controls.
    return {
      material: 'clear', tint: 0.41, blur: 4, optics: dockOptics, backdrop: '.mobile-shell',
      except: '.ms-page, .ms-queue-rail, .ms-mini, .ms-tabs', swell: false,
    };
  }
  if (owner.matches('.lp-transport, .lp-back, .lp-like-current, .lp-more-toggle')) {
    const transport = owner.classList.contains('lp-transport');
    return {
      material: 'clear', tint: transport ? 0.25 : 0.36, blur: transport ? 5 : 2,
      optics: transport ? playerOptics : playerActionOptics, backdrop: '.lyrics-page',
      except: '.lp-body, .lp-header', swell: false,
    };
  }
  // Independent controls keep their hit area's shape even near another glass surface.
  return { material: 'tinted', optics: kind === 'field' || kind === 'panel' ? fieldOptics : actionOptics, swell: false };
}

function wrapField(input: HTMLElement) {
  const wrapper = document.createElement('tongpin-glass-field');
  const style = getComputedStyle(input);
  if (Number(style.flexGrow) > 0) wrapper.style.flexGrow = style.flexGrow;
  if (style.alignSelf !== 'auto') wrapper.style.alignSelf = style.alignSelf;
  input.before(wrapper);
  moveField(input, wrapper, null);
  return wrapper;
}

type AtomicParent = HTMLElement & { moveBefore?: (node: Node, child: Node | null) => void };

function needsBlur(input: HTMLElement) {
  return document.activeElement === input && typeof (input as AtomicParent).moveBefore !== 'function';
}

function moveField(input: HTMLElement, parent: AtomicParent, before: Node | null) {
  // Re-focusing after a detach restores the caret, but commits unfinished IME
  // text. An atomic move keeps the live editor, keyboard and selection intact.
  if (input.isConnected && parent.isConnected && parent.moveBefore) parent.moveBefore(input, before);
  else parent.insertBefore(input, before);
}

function widgetFor(record: Control, dark: boolean, color: string) {
  const input = record.widget!;
  const theme = dark ? 'dark' : 'light';
  if (record.kind === 'range') {
    return <RangeSlider
      label="" showValue={false} value={input.valueAsNumber}
      min={input.min === '' ? 0 : Number(input.min)}
      max={input.max === '' ? 100 : Number(input.max)}
      step={input.step === '' || input.step === 'any' ? 1 : Number(input.step)}
      color={color} theme={theme} size="sm"
    />;
  }
  if (record.kind === 'switch') {
    return <Switch label="" checked={input.checked} disabled={input.disabled} size="sm" color={color} theme={theme} />;
  }
  return <Checkbox label="" checked={input.checked} disabled={input.disabled} size="sm"
    shape={input.type === 'radio' ? 'circle' : 'rounded'} color={color} theme={theme} />;
}

function createRecord(original: HTMLElement, id: string, graphics: boolean): Control | null {
  const kind = classify(original);
  let owner = original;
  let widget: HTMLInputElement | undefined;
  if (kind === 'choice') {
    const label = original.closest('label') || (original instanceof HTMLInputElement ? original.labels?.[0] : null);
    if (!label) return null;
    owner = label;
  } else if (kind === 'field' || (kind === 'action' && original instanceof HTMLInputElement)) {
    // Keep the search form's integrated icon, field and submit target together.
    owner = original.closest<HTMLElement>('.search-field, .ms-collection-filter') || wrapField(original);
  } else if (kind === 'range' || kind === 'switch' || kind === 'check') {
    if (!graphics) return null;
    widget = original as HTMLInputElement;
    owner = original.nextElementSibling?.matches('.ms-switch-track')
      ? original.nextElementSibling as HTMLElement
      : wrapField(original);
  }

  if (getComputedStyle(owner).position === 'static') owner.dataset.tpGlassPosition = '';
  owner.dataset.tpGlassControl = kind;
  return { id, original, owner, kind, widget, visible: false };
}

function removeRecord({ original, owner, pane, kind }: Control) {
  if (kind === 'segments') owner.querySelectorAll('.tongpin-glass-highlight').forEach(element => element.remove());
  pane?.remove();
  delete owner.dataset.tpGlassControl;
  delete owner.dataset.tpGlassPosition;
  if (owner.localName !== 'tongpin-glass-field') return;
  const unwrap = () => {
    if (original.parentElement === owner && owner.parentElement) moveField(original, owner.parentElement, owner);
    owner.remove();
  };
  if (needsBlur(original) && original.parentElement === owner) {
    // Older WebViews cannot move an active editor atomically. Drop the skin
    // immediately but leave the input in place until the user finishes.
    owner.style.display = 'contents';
    original.addEventListener('blur', unwrap, { once: true });
  } else unwrap();
}

function attachPane(record: Control) {
  const { widget, owner } = record;
  if (record.kind === 'menu') {
    const menu = record.pane ?? document.createElement('tongpin-glass-menu');
    if (menu.parentElement !== owner) owner.prepend(menu);
    record.pane = menu;
    return menu;
  }
  const pane = record.pane ?? document.createElement(widget ? 'tongpin-glass-widget' : 'tongpin-glass-pane');
  pane.setAttribute('aria-hidden', 'true');
  if (widget) pane.inert = true;
  else {
    pane.dataset.glassHost = '';
    pane.dataset.glassSkip = '';
  }
  // The album button remains the click target, but only the play icon needs a glass surface.
  const anchor = owner.matches(shelfButton) ? owner.querySelector('.listening-art > span') ?? owner : owner;
  if (pane.parentElement !== anchor) {
    // The first labelable descendant of an implicit label must stay the native input.
    if (widget) anchor.append(pane);
    else anchor.prepend(pane);
  }
  record.pane = pane;
  return pane;
}

function renderSegments(group: HTMLElement, graphics: boolean) {
  const selected = group.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  group.querySelectorAll<HTMLElement>('[role="tab"]').forEach(option => {
    const existing = option.querySelector(':scope > .tongpin-glass-highlight');
    if (option === selected && !existing) {
      const highlight = document.createElement('span');
      highlight.className = 'tongpin-glass-highlight';
      highlight.dataset.glassHighlight = '';
      highlight.setAttribute('aria-hidden', 'true');
      option.prepend(highlight);
    } else if (option !== selected) existing?.remove();
  });
  return graphics ? <GlassLens value={selected?.id ?? null} /> : null;
}

function TrackMenu({ owner }: { owner: HTMLElement }) {
  // A closed ellipsis in a regular list has no visible glass. On WebView,
  // painting a canvas for every one on scroll is especially expensive. Use
  // the existing button until the first activation, then keep the real
  // GlassMenu mounted for focus return until the row leaves the viewport.
  const [mounted, setMounted] = useState(() => !document.documentElement.hasAttribute('data-tongpin-android')
    || !!owner.closest('.tg-album-shelf'));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (mounted) return;
    const trigger = owner.querySelector<HTMLElement>('.tg-menu-fallback > :is(.tg-menu-trigger, summary)');
    if (!trigger) return;
    const activate = (event: Event) => {
      if (event.defaultPrevented || !getGlassEngine() || owner.querySelector('.tg-menu-items[data-menu-open], details[open]')) return;
      event.preventDefault();
      trigger.blur();
      setMounted(true);
      setOpen(true);
    };
    trigger.addEventListener('click', activate);
    return () => trigger.removeEventListener('click', activate);
  }, [mounted, owner]);
  useLayoutEffect(() => {
    if (!open) return;
    const goBack = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
    };
    document.addEventListener('tongpin:dismiss-track-menu', goBack);
    return () => document.removeEventListener('tongpin:dismiss-track-menu', goBack);
  }, [open]);
  if (!mounted) return null;
  const actions = Array.from(owner.querySelectorAll<HTMLButtonElement>('.tg-menu-items button'));
  return <GlassMenu tempo="quick" open={open} onOpenChange={setOpen}>
    <GlassMenuTrigger className="tg-menu-trigger" aria-label={owner.dataset.menuLabel}>
      <span aria-hidden="true">⋯</span>
    </GlassMenuTrigger>
    <GlassMenuContent className="tg-track-menu-popup" align="end" aria-label={owner.dataset.menuLabel}
      data-track-menu-owner={owner.dataset.tpTrackMenu}>
      {actions.map(button => {
        // Reuse only the original decorative glyph. The native button keeps
        // ownership of the action, its disabled state and the song identity.
        const icon = button.querySelector(':scope > svg');
        return <GlassMenuItem key={button.title} className="tg-track-menu-item"
          aria-label={button.getAttribute('aria-label') || button.title}
          aria-haspopup={button.getAttribute('aria-haspopup') === 'dialog' ? 'dialog' : undefined}
          data-liked={button.classList.contains('ms-liked') ? '' : undefined}
          disabled={button.disabled} onSelect={() => button.click()}>
          {icon && <span aria-hidden="true" className="tg-track-menu-icon"
            ref={slot => { if (slot) slot.replaceChildren(icon.cloneNode(true)); }} />}
          {button.title}
        </GlassMenuItem>;
      })}
    </GlassMenuContent>
  </GlassMenu>;
}

export function mountTongpinGlass() {
  const html = document.documentElement;
  if (html.hasAttribute('data-tongpin-ios')) return;
  const graphics = getGlassEngine() !== null;
  const host = document.createElement('div');
  host.hidden = true;
  document.body.append(host);
  const root = createRoot(host);
  const originals = new Map<HTMLElement, Control>();
  const surfaces = new Map<HTMLElement, Control>();
  const visible = new Set<Control>();
  const events = new AbortController();
  const { signal } = events;
  let nextId = 0;
  let frame = 0;

  const paint = () => {
    frame = 0;
    const theme = getComputedStyle(html);
    const color = theme.getPropertyValue('--theme-accent').trim() || '#416b55';
    const checkboxFill = theme.getPropertyValue('--tp-checkbox-fill').trim() || color;
    const dark = theme.colorScheme === 'dark';
    const content = Array.from(visible, record => {
      if (record.kind === 'segments') {
        return createPortal(renderSegments(record.owner, graphics), record.owner, record.id);
      }
      // The selection lens belongs to the group. The three individual
      // panes are hidden in CSS and would never be presented.
      if (record.owner.matches('.search-scope-tabs > button')) return null;
      if (record.kind === 'menu') {
        return createPortal(<TrackMenu owner={record.owner} />, attachPane(record), record.id);
      }
      if (!graphics) return null;
      const pane = attachPane(record);
      if (record.widget) {
        const fullPlayer = record.owner.closest('.lyrics-page') !== null;
        const checkbox = record.kind === 'check' && record.widget.type === 'checkbox';
        const fill = fullPlayer ? '#eee9e1' : color;
        return createPortal(widgetFor(record, dark || fullPlayer, checkbox ? checkboxFill : fill), pane, record.id);
      }
      return createPortal(
        <GlassLayer {...surfaceProps(record)} pull={false} trigger="[data-tp-glass-control]" />,
        pane, record.id,
      );
    });
    root.render(content);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const layout = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const record = surfaces.get(target as HTMLElement);
      if (!record || record.visible === isIntersecting) continue;
      record.visible = isIntersecting;
      if (isIntersecting) visible.add(record);
      else visible.delete(record);
    }
    schedule();
  }, { rootMargin: '120px 0px' });

  const register = (element: Element) => {
    if (!(element instanceof HTMLElement) || !element.isConnected || originals.has(element) || element.closest(managed + ', [data-tp-glass-ignore], .tg-menu-fallback')) return;
    if (!graphics && element.matches(menus)) return;
    if (needsBlur(element) && element.matches(fields)) {
      element.addEventListener('blur', () => register(element), { once: true, signal });
      return;
    }
    const record = createRecord(element, String(++nextId), graphics);
    if (!record || surfaces.has(record.owner)) return;
    originals.set(element, record);
    surfaces.set(record.owner, record);
    layout.observe(record.owner);
  };
  const visit = (element: Element) => {
    if (element.closest(managed)) return;
    if (element.matches(candidates)) register(element);
    for (const candidate of element.querySelectorAll(candidates)) register(candidate);
  };

  const disposeRemoved = () => {
    for (const [element, record] of originals) {
      if (element.isConnected && record.owner.isConnected
        && (record.owner.localName !== 'tongpin-glass-field' || element.parentElement === record.owner)) continue;
      layout.unobserve(record.owner);
      visible.delete(record);
      originals.delete(element);
      surfaces.delete(record.owner);
      removeRecord(record);
    }
    schedule();
  };
  const refresh = (element: HTMLElement) => {
    const record = originals.get(element) ?? surfaces.get(element);
    if (record?.visible && record.widget) schedule();
    record?.pane?.dispatchEvent(new Event('glass-measure'));
    if (element.closest(segments)) schedule();
  };
  const refreshPlayer = (player: HTMLElement) => {
    for (const { owner } of visible) {
      if (player.contains(owner)) refresh(owner);
    }
  };
  const changes = new MutationObserver(records => {
    let removed = false;
    for (const change of records) {
      if (!(change.target instanceof HTMLElement)) continue;
      if (change.target.closest(managed)) continue;
      if (change.type === 'childList') {
        let hasUIChange = false;
        for (const node of change.addedNodes) {
          if (node instanceof Element && !node.matches(managed + ', canvas, .tongpin-glass-highlight')) {
            visit(node);
            hasUIChange = true;
          }
        }
        for (const node of change.removedNodes) {
          if (node instanceof HTMLElement && !node.matches(managed + ', canvas, .tongpin-glass-highlight')) removed = true;
        }
        const record = surfaces.get(change.target);
        if (record?.visible && graphics && record.kind !== 'segments') {
          if (record.pane?.parentElement !== record.owner) schedule();
          else if (hasUIChange) refresh(change.target);
        }
      } else if (change.target === html && change.attributeName === 'data-theme') {
        for (const record of visible) refresh(record.original);
        schedule();
      } else if (change.attributeName === 'data-sampled' && change.target.matches('.lyrics-page')) {
        refreshPlayer(change.target);
      } else refresh(change.target);
    }
    if (removed) disposeRemoved();
  });
  visit(document.body);
  changes.observe(html, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['class', 'data-theme', 'data-sampled', 'disabled', 'checked', 'hidden', 'open', 'value', 'min', 'max', 'step',
      'aria-current', 'aria-selected', 'aria-pressed', 'aria-checked', 'aria-expanded', 'aria-valuetext'],
  });
  const onControlChange = (event: Event) => {
    if (event.target instanceof HTMLElement) refresh(event.target);
    if (event.target instanceof HTMLInputElement && event.target.type === 'radio') schedule();
  };
  for (const type of ['input', 'change', 'tongpin:control-sync']) {
    document.addEventListener(type, onControlChange, { capture: true, signal });
  }
  document.addEventListener('transitionend', event => {
    if (event.propertyName === '--lp-color-1' && event.target instanceof HTMLElement && event.target.matches('.lyrics-page')) {
      refreshPlayer(event.target);
    }
  }, { signal });
  document.addEventListener('reset', schedule, { capture: true, signal });
  return () => {
    changes.disconnect();
    layout.disconnect();
    events.abort();
    cancelAnimationFrame(frame);
    root.unmount();
    for (const record of originals.values()) removeRecord(record);
    host.remove();
    disposeGlassRuntime();
    disposeGlassEngine();
  };
}
