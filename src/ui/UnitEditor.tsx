/** Every number of every kind, editable. */
import type { TargetedEvent } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

import { CATALOG_FIELDS, DEFAULT_CATALOG, displayUnit, getCatalogValue, toDisplayValue } from '../game';
import type { CatalogField, CatalogGroup } from '../game';
import type { Store, UnitKind } from '../state/types';
import { ConfirmButton, Stepper, textFieldGuards } from './controls';
import { stepEntry, typedEntry } from './editorValues';
import { Icon, UnitIcon } from './icons';
import { kindName } from './labels';

/** The kind whose numbers are shown. */
export interface EditorTarget {
  group: CatalogGroup;
  kind: UnitKind;
}

type Choice = EditorTarget;

const SECTIONS: readonly { group: CatalogGroup; title: string; kinds: UnitKind[] }[] = [
  { group: 'site', title: 'Sites', kinds: Object.keys(DEFAULT_CATALOG.sites) as UnitKind[] },
  { group: 'defence', title: 'Blue defences', kinds: Object.keys(DEFAULT_CATALOG.defences) as UnitKind[] },
  { group: 'launcher', title: 'Red launchers', kinds: Object.keys(DEFAULT_CATALOG.launchers) as UnitKind[] },
];

const fieldsOf = ({ group, kind }: Choice): CatalogField[] =>
  CATALOG_FIELDS.filter((f) => f.group === group && f.kind === kind);

/** Puts one kind back to its default name and numbers. */
export function resetUnit(store: Pick<Store, 'setCatalogName' | 'setCatalogValue'>, choice: Choice): void {
  store.setCatalogName(choice.group, choice.kind, kindName(DEFAULT_CATALOG, choice.group, choice.kind));
  for (const field of fieldsOf(choice)) store.setCatalogValue(field, getCatalogValue(DEFAULT_CATALOG, field));
}

function NameField({ store, choice }: { store: Store; choice: Choice }) {
  const [draft, setDraft] = useState<string | null>(null);
  const name = kindName(store.catalog.value, choice.group, choice.kind);
  return (
    <label class="sc-name-field">
      <span>Display name</span>
      <input
        class="sc-input"
        type="text"
        maxLength={24}
        enterKeyHint="done"
        value={draft ?? name}
        onInput={(e: TargetedEvent<HTMLInputElement>) => setDraft(e.currentTarget.value)}
        onBlur={() => {
          if (draft !== null && draft.trim() !== '') store.setCatalogName(choice.group, choice.kind, draft);
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        {...textFieldGuards}
      />
    </label>
  );
}

function Field({ store, field }: { store: Store; field: CatalogField }) {
  // What is read and typed: km/h for a speed.
  const value = toDisplayValue(field, getCatalogValue(store.catalog.value, field));
  const changed = value !== toDisplayValue(field, getCatalogValue(DEFAULT_CATALOG, field));
  const unit = displayUnit(field) || (field.max === 1 ? '0 to 1' : '');
  const set = (next: number): void => store.setCatalogValue(field, next);
  return (
    <div class={`sc-editor-field${changed ? ' sc-changed' : ''}`}>
      <span class="sc-editor-label">
        {field.label}
        {unit && <em> ({unit})</em>}
      </span>
      <Stepper
        label={field.label}
        value={value}
        onStep={(dir, times) => set(stepEntry(field, getCatalogValue(store.catalog.peek(), field), dir, times))}
        onType={(text) => {
          const next = typedEntry(field, text);
          if (next !== null) set(next);
        }}
      />
    </div>
  );
}

async function copyText(text: string, area: HTMLTextAreaElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older WebViews: copy the selected text of the field instead.
    if (!area) return false;
    area.focus();
    area.select();
    return document.execCommand('copy');
  }
}

/** "Copy all as text" and "Paste from text" share this page. */
function TextPage({ store, mode }: { store: Store; mode: 'copy' | 'paste' }) {
  const [text, setText] = useState(() => (mode === 'copy' ? store.exportCatalog() : ''));
  const [result, setResult] = useState<string[] | null>(null);
  const [area, setArea] = useState<HTMLTextAreaElement | null>(null);
  return (
    <div class="sc-text-page">
      <div class="sc-row">
        {mode === 'copy' ? (
          <button
            type="button"
            class="sc-btn sc-primary"
            onClick={() =>
              void copyText(text, area).then((ok) =>
                setResult([ok ? 'Copied.' : 'Could not copy. Select the text below and copy it.']),
              )
            }
          >
            Copy
          </button>
        ) : (
          <>
            <button
              type="button"
              class="sc-btn"
              onClick={() => {
                Promise.resolve()
                  .then(() => navigator.clipboard.readText())
                  .then(
                    (clip) => setText(clip),
                    () => setResult(['Could not read the clipboard. Long-press the field and paste.']),
                  );
              }}
            >
              Paste clipboard
            </button>
            <button
              type="button"
              class="sc-btn sc-primary"
              disabled={text.trim() === ''}
              onClick={() => {
                const before = store.catalog.peek();
                const problems = store.importCatalog(text);
                const applied = store.catalog.peek() !== before;
                setResult(applied ? [problems.length ? 'Applied, with these changes:' : 'Applied.', ...problems] : problems);
              }}
            >
              Apply
            </button>
          </>
        )}
      </div>
      {result && (
        <ul class="sc-problems" role="status">
          {result.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      <textarea
        ref={setArea}
        class="sc-input sc-textarea"
        aria-label={mode === 'copy' ? 'Unit numbers as text' : 'Paste unit numbers here'}
        placeholder={mode === 'paste' ? 'Paste unit numbers here' : ''}
        readOnly={mode === 'copy'}
        spellcheck={false}
        value={text}
        onInput={(e: TargetedEvent<HTMLTextAreaElement>) => setText(e.currentTarget.value)}
        {...textFieldGuards}
      />
    </div>
  );
}

export function UnitEditor({
  store,
  initial,
  onClose,
}: {
  store: Store;
  /** The kind to open on; the first one when absent. */
  initial?: EditorTarget | null;
  onClose: () => void;
}) {
  const [choice, setChoice] = useState<Choice>(initial ?? { group: 'site', kind: 'city' });
  const [page, setPage] = useState<'fields' | 'copy' | 'paste'>('fields');
  const catalog = store.catalog.value;
  const list = useRef<HTMLElement>(null);
  // Opened on a kind far down the list: bring it into view.
  useLayoutEffect(() => {
    const nav = list.current;
    const item = nav?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!nav || !item) return;
    const below = item.getBoundingClientRect().bottom - nav.getBoundingClientRect().bottom;
    if (below > 0) nav.scrollTop += below + nav.clientHeight / 2 - item.offsetHeight / 2;
  }, []);
  return (
    <div class="sc-backdrop">
      <section class="sc-editor sc-panel" role="dialog" aria-label="Unit editor">
        <header class="sc-head">
          <h2>Unit editor</h2>
          <button type="button" class={`sc-btn${page === 'copy' ? ' sc-on' : ''}`} onClick={() => setPage('copy')}>
            Copy all as text
          </button>
          <button type="button" class={`sc-btn${page === 'paste' ? ' sc-on' : ''}`} onClick={() => setPage('paste')}>
            Paste from text
          </button>
          <ConfirmButton text="Reset all" confirm="Really reset all?" onConfirm={() => store.resetCatalog()} />
          <button type="button" class="sc-btn sc-icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <p class="sc-editor-note">
          Numbers are game values, not exact real data. Change them as you like.
          {store.phase.value !== 'plan' && ' The run under way keeps the old ones.'}
        </p>
        <div class="sc-editor-main">
          <nav class="sc-scroll sc-editor-list" ref={list}>
            {SECTIONS.map((section) => (
              <div key={section.group}>
                <h3>{section.title}</h3>
                {section.kinds.map((kind) => {
                  const on = page === 'fields' && choice.group === section.group && choice.kind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      class={`sc-btn sc-editor-item sc-${section.group === 'launcher' ? 'red' : 'blue'}${on ? ' sc-on' : ''}`}
                      aria-pressed={on}
                      onClick={() => {
                        setChoice({ group: section.group, kind });
                        setPage('fields');
                      }}
                    >
                      <UnitIcon kind={kind} size={24} />
                      <span>{kindName(catalog, section.group, kind)}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
          <div class="sc-scroll sc-editor-detail" key={`${page}-${choice.group}-${choice.kind}`}>
            {page === 'fields' ? (
              <>
                <div class="sc-editor-top">
                  <NameField store={store} choice={choice} />
                  <button type="button" class="sc-btn" onClick={() => resetUnit(store, choice)}>
                    Reset this unit
                  </button>
                </div>
                <div class="sc-editor-grid">
                  {fieldsOf(choice).map((field) => (
                    <Field key={field.key} store={store} field={field} />
                  ))}
                </div>
              </>
            ) : (
              <TextPage store={store} mode={page} />
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
