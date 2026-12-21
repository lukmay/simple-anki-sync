import { Plugin } from 'obsidian';
import { SimpleAnkiSyncSettings } from './settings';

const DATA_APPLIED = 'rowToggleApplied';
const CLASS_TABLE = 'row-toggle-table';
const CLASS_COLLAPSED = 'is-collapsed';
const CLASS_TRIGGER = 'row-toggle-trigger';
const CLASS_READING = 'row-toggle-reading';
const CLASS_BUTTON = 'row-toggle-button';
const CLASS_TEXT = 'row-toggle-text';
const CLASS_WRAPPER = 'row-toggle-wrapper';
const WRAPPER_SELECTORS = ['.table-wrapper', '.cm-table-widget'];
const TEXT_OFFSET_VAR = '--row-toggle-text-offset';
const MARKDOWN_VIEW_SELECTOR = '.markdown-preview-view, .markdown-source-view.mod-cm6';
const TOGGLE_LABEL = 'Toggle answer row';

const isElement = (node: Node): node is Element => node.nodeType === Node.ELEMENT_NODE;

const isTable = (element: Element): element is HTMLTableElement => element.tagName === 'TABLE';

const stopEvent = (event: Event) => {
  event.preventDefault();
  event.stopPropagation();
};

export class TableToggleManager {
  private settings: SimpleAnkiSyncSettings;
  private readonly observers = new Map<Document, MutationObserver>();

  constructor(settings: SimpleAnkiSyncSettings) {
    this.settings = settings;
  }

  updateSettings(settings: SimpleAnkiSyncSettings): void {
    this.settings = settings;
  }

  registerMarkdownPostProcessor(plugin: Plugin): void {
    plugin.registerMarkdownPostProcessor((el) => this.decorateTables(el));
  }

  attachDocument(doc: Document): void {
    if (!doc.body || this.observers.has(doc)) {
      return;
    }

    const observer = new MutationObserver((mutations) => {
      if (!this.settings.enableAnswerToggle) {
        return;
      }

      for (const mutation of mutations) {
        for (const node of Array.from(mutation.addedNodes)) {
          this.decorateTables(node);
        }
      }
    });

    observer.observe(doc.body, {
      childList: true,
      subtree: true,
    });
    this.observers.set(doc, observer);
    this.applySettingsIn(doc.body);
  }

  detachDocument(doc: Document): void {
    const observer = this.observers.get(doc);
    if (!observer) {
      return;
    }

    observer.disconnect();
    this.observers.delete(doc);
    this.removeToggleDecorations(doc.body);
  }

  onUnload(): void {
    for (const doc of Array.from(this.observers.keys())) {
      this.detachDocument(doc);
    }
  }

  applySettings(): void {
    for (const doc of this.observers.keys()) {
      this.applySettingsIn(doc.body);
    }
  }

  setTablesCollapsedInScope(container: HTMLElement, collapsed: boolean): void {
    this.decorateTables(container);
    this.setAllTablesCollapsed(collapsed, container);
  }

  private applySettingsIn(root: HTMLElement): void {
    if (this.settings.enableAnswerToggle) {
      this.decorateTables(root);
      this.setAllTablesCollapsed(this.settings.defaultCollapsed, root);
    } else {
      this.removeToggleDecorations(root);
    }
  }

  private decorateTables(container: Node): void {
    if (!this.settings.enableAnswerToggle) {
      return;
    }

    if (!isElement(container)) {
      return;
    }

    const tables = isTable(container)
      ? [container]
      : Array.from(container.querySelectorAll('table'));

    for (const table of tables) {
      this.decorateTable(table);
    }
  }

  private decorateTable(table: HTMLTableElement): void {
    if (table.dataset[DATA_APPLIED] === 'true') {
      return;
    }

    if (!this.isInsideMarkdownView(table)) {
      return;
    }

    if (!this.isTargetTable(table)) {
      this.setWrapperClass(table, false);
      return;
    }

    const headerCell = table.tHead?.rows?.[0]?.cells?.[0];
    if (!headerCell) {
      return;
    }

    table.dataset[DATA_APPLIED] = 'true';
    table.classList.add(CLASS_TABLE);
    headerCell.classList.add(CLASS_TRIGGER);
    this.setWrapperClass(table, true);

    if (this.isInLivePreview(table)) {
      this.attachLivePreviewToggle(table, headerCell);
    } else {
      this.decorateReadingViewHeader(table, headerCell);
    }

    this.setTableCollapsed(table, this.settings.defaultCollapsed);
  }

  private isInLivePreview(table: HTMLTableElement): boolean {
    return table.closest('.markdown-source-view.mod-cm6') !== null;
  }

  private decorateReadingViewHeader(
    table: HTMLTableElement,
    headerCell: HTMLTableCellElement
  ): void {
    headerCell.addClass(CLASS_READING);

    const textWrapper = this.wrapHeaderText(headerCell);
    const toggleButton = this.createToggleButton(headerCell);
    this.ensureToggleSpacing(headerCell, textWrapper, toggleButton);

    const toggle = () => {
      this.setTableCollapsed(table, !table.classList.contains(CLASS_COLLAPSED));
    };

    toggleButton.addEventListener('click', (event) => {
      stopEvent(event);
      toggle();
    });
    toggleButton.addEventListener('pointerdown', stopEvent);
    toggleButton.addEventListener('mousedown', stopEvent);
  }

  private attachLivePreviewToggle(
    table: HTMLTableElement,
    headerCell: HTMLTableCellElement
  ): void {
    // Deliberately no DOM mutation inside the CM6 table widget. Injecting a
    // <button> or wrapping children in a <span> here breaks CodeMirror's
    // pos↔coord mapping and causes ArrowDown below the card to snap the
    // cursor back into the top cell. The arrow glyph is drawn via a CSS
    // ::before pseudo-element on the header cell instead.
    const toggle = () => {
      this.setTableCollapsed(table, !table.classList.contains(CLASS_COLLAPSED));
    };

    const isInIndicatorZone = (event: MouseEvent): boolean => {
      const rect = headerCell.getBoundingClientRect();
      const fontSize = Number.parseFloat(getComputedStyle(headerCell).fontSize || '16');
      return event.clientX - rect.left < fontSize * 1.6;
    };

    headerCell.addEventListener('click', (event) => {
      if (!isInIndicatorZone(event)) return;
      stopEvent(event);
      toggle();
    });
    headerCell.addEventListener('pointerdown', (event) => {
      if (!isInIndicatorZone(event)) return;
      stopEvent(event);
    });
    headerCell.addEventListener('mousedown', (event) => {
      if (!isInIndicatorZone(event)) return;
      stopEvent(event);
    });
  }


  private wrapHeaderText(cell: HTMLTableCellElement): HTMLSpanElement {
    const existing = cell.querySelector<HTMLSpanElement>(`:scope > span.${CLASS_TEXT}`);
    if (existing) {
      return existing;
    }

    const children = Array.from(cell.childNodes);
    const wrapper = cell.createSpan({ cls: CLASS_TEXT });
    wrapper.append(...children);
    return wrapper;
  }

  private unwrapHeaderText(cell: HTMLTableCellElement): void {
    const wrapper = cell.querySelector(`:scope > .${CLASS_TEXT}`);
    if (!wrapper) {
      return;
    }

    wrapper.replaceWith(...Array.from(wrapper.childNodes));
  }

  private createToggleButton(headerCell: HTMLTableCellElement): HTMLButtonElement {
    return headerCell.createEl('button', {
      type: 'button',
      cls: CLASS_BUTTON,
      prepend: true,
      attr: {
        'aria-label': TOGGLE_LABEL,
        'aria-expanded': 'false',
      },
    });
  }

  private ensureToggleSpacing(
    headerCell: HTMLTableCellElement,
    textWrapper: HTMLSpanElement,
    toggleButton: HTMLButtonElement
  ): void {
    // Only needed in reading view; preview is already correct.
    if (!headerCell.closest('.markdown-reading-view')) {
      return;
    }

    const applySpacing = () => {
      if (!headerCell.isConnected) return;

      const buttonRect = toggleButton.getBoundingClientRect();
      const textRect = textWrapper.getBoundingClientRect();
      if (buttonRect.width === 0 || textRect.width === 0) return;

      const fontSize = Number.parseFloat(getComputedStyle(headerCell).fontSize || '16');
      const desiredGapPx = fontSize * 0.25;
      const desiredLeft = buttonRect.right + desiredGapPx;
      const currentLeft = textRect.left;

      if (currentLeft >= desiredLeft - 0.5) {
        return;
      }

      const currentMargin = Number.parseFloat(getComputedStyle(textWrapper).marginLeft || '0');
      const delta = desiredLeft - currentLeft;
      const nextMargin = currentMargin + delta;
      textWrapper.setCssProps({ [TEXT_OFFSET_VAR]: `${nextMargin}px` });
    };

    window.requestAnimationFrame(applySpacing);
  }

  private setTableCollapsed(table: HTMLTableElement, collapsed: boolean): void {
    table.classList.toggle(CLASS_COLLAPSED, collapsed);
    const button = table.querySelector(`.${CLASS_BUTTON}`);
    if (button) {
      button.setAttribute('aria-expanded', String(!collapsed));
    }
  }

  private setAllTablesCollapsed(collapsed: boolean, container: HTMLElement): void {
    const tables = Array.from(container.querySelectorAll<HTMLTableElement>(`table.${CLASS_TABLE}`));
    for (const table of tables) {
      this.setTableCollapsed(table, collapsed);
    }
  }

  private removeToggleDecorations(container: HTMLElement): void {
    const tables = Array.from(container.querySelectorAll<HTMLTableElement>(`table.${CLASS_TABLE}`));
    for (const table of tables) {
      table.classList.remove(CLASS_TABLE, CLASS_COLLAPSED);
      delete table.dataset[DATA_APPLIED];
      this.setWrapperClass(table, false);

      const headerCell = table.tHead?.rows?.[0]?.cells?.[0];
      if (headerCell) {
        headerCell.classList.remove(CLASS_TRIGGER, CLASS_READING);
        const button = headerCell.querySelector(`.${CLASS_BUTTON}`);
        if (button) {
          button.remove();
        }
        this.unwrapHeaderText(headerCell);
      }
    }
  }

  private setWrapperClass(table: HTMLTableElement, enabled: boolean): void {
    for (const selector of WRAPPER_SELECTORS) {
      table.closest(selector)?.toggleClass(CLASS_WRAPPER, enabled);
    }
  }

  private isInsideMarkdownView(table: HTMLTableElement): boolean {
    return Boolean(table.closest(MARKDOWN_VIEW_SELECTOR));
  }

  private isTargetTable(table: HTMLTableElement): boolean {
    if (!table.tHead || table.tHead.rows.length !== 1) {
      return false;
    }

    const headRow = table.tHead.rows[0];
    if (headRow.cells.length !== 1) {
      return false;
    }

    const body = table.tBodies[0];
    if (!body || body.rows.length !== 1) {
      return false;
    }

    return body.rows[0].cells.length === 1;
  }
}
