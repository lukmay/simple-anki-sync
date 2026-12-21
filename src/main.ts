import { Plugin, TFile, MarkdownView, Notice, arrayBufferToBase64, ObsidianProtocolData, parseLinktext } from 'obsidian';
import { AnkiService } from './anki-service';
import { ObsidianNote, ProcessedMediaResult } from './types';
import { DEFAULT_SETTINGS, SimpleAnkiSyncSettingTab, SimpleAnkiSyncSettings } from './settings';
import { TableToggleManager } from './table-toggle';
import { isExcalidrawFile, renderExcalidrawPng } from './excalidraw';

// Regex-Templates
const DECK_TAG = /#anki\/([^\s]+)/;
const NOTE_ID_COMMENT = /<!--ANKI_NOTE_ID:(\d+)-->/;
const NOTE_ID_COMMENT_GLOBAL = /<!--ANKI_NOTE_ID:(\d+)-->/g;
const MEDIA_EMBED = /!\[\[([^|\]\n]+)(?:\|(\d+))?\]\]/g;
const AUDIO_EXTENSIONS = new Set(['flac', 'm4a', 'mp3', 'ogg', 'wav', 'webm', '3gp']);
const BLOCK_LATEX = /\$\$([\s\S]*?)\$\$/g;
const INLINE_LATEX = /(?<![$\\])\$([^$]+?)(?<!\\)\$/g;

const EMPTY_ANKI_BLOCK = `|     |\n| --- |\n|     |`;

export default class SimpleAnkiSyncPlugin extends Plugin {
  anki!: AnkiService;
  public settings: SimpleAnkiSyncSettings = DEFAULT_SETTINGS;
  private tableToggle!: TableToggleManager;

  async onload() {
    this.anki = new AnkiService();

    await this.loadSettings();

    this.tableToggle = new TableToggleManager(this.settings);
    this.tableToggle.registerMarkdownPostProcessor(this);
    this.tableToggle.attachDocument(this.app.workspace.containerEl.doc);
    this.app.workspace.onLayoutReady(() => {
      this.app.workspace.iterateAllLeaves((leaf) => {
        this.tableToggle.attachDocument(leaf.view.containerEl.doc);
      });
    });
    this.registerEvent(
      this.app.workspace.on('window-open', (_workspaceWindow, win) => {
        this.tableToggle.attachDocument(win.document);
      })
    );
    this.registerEvent(
      this.app.workspace.on('window-close', (_workspaceWindow, win) => {
        this.tableToggle.detachDocument(win.document);
      })
    );

    this.addSettingTab(new SimpleAnkiSyncSettingTab(this.app, this));

    this.addCommand({
      id: 'sync-current-file-with-anki',
      name: 'Sync current file with Anki',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (view?.file) {
          if (!checking) void this.syncFile(view.file);
          return true;
        }
        return false;
      },
    });

    this.addCommand({
      id: 'sync-vault-with-anki',
      name: 'Sync entire vault with Anki',
      callback: async () => {
        await this.syncVault();
      },
    });

    this.addCommand({
      id: 'unsync-current-file-with-anki',
      name: 'Unsync current file with Anki',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (view?.file) {
          if (!checking) void this.unSyncFile(view.file);
          return true;
        }
        return false;
      },
    });

    this.addCommand({
      id: 'collapse-anki-card-tables',
      name: 'Collapse all Anki card tables on page',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view) return false;
        if (checking) return true;
        if (!this.settings.enableAnswerToggle) {
          new Notice('Answer table toggles are disabled in settings.');
          return;
        }
        this.tableToggle.setTablesCollapsedInScope(view.contentEl, true);
      },
    });

    this.addCommand({
      id: 'expand-anki-card-tables',
      name: 'Expand all Anki card tables on page',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view) return false;
        if (checking) return true;
        if (!this.settings.enableAnswerToggle) {
          new Notice('Answer table toggles are disabled in settings.');
          return;
        }
        this.tableToggle.setTablesCollapsedInScope(view.contentEl, false);
      },
    });

    this.addCommand({
      id: 'insert-empty-anki-card',
      name: 'Insert empty Anki card block',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view || !view.editor) return false;
        if (checking) return true;

        const editor = view.editor;
        editor.replaceRange(EMPTY_ANKI_BLOCK, editor.getCursor());
        if (this.settings.enableAnswerToggle) {
          window.setTimeout(() => {
            this.tableToggle?.setTablesCollapsedInScope(view.contentEl, false);
          }, 0);
        }
        return;
      },
    });

    this.registerObsidianProtocolHandler('simple-anki-sync', this.handleCustomProtocol.bind(this));
  }

  private async handleCustomProtocol(params: ObsidianProtocolData) {
    if (params.action === 'simple-anki-sync') {
      const { file, noteId } = params;
      if (!file || !noteId) return;

      const abstractFile = this.app.vault.getAbstractFileByPath(file);
      if (!(abstractFile instanceof TFile)) return;

      const leaf = this.app.workspace.getLeaf(false);
      await leaf.openFile(abstractFile);

      const content = await this.app.vault.read(abstractFile);
      const lines = content.split('\n');

      const searchFor = `<!--ANKI_NOTE_ID:${noteId}-->`;
      const lineNumber = lines.findIndex(line => line.includes(searchFor));

      if (lineNumber !== -1) {
        // Find where the trailing Anki comment or `<br>` tags start, so we can place the cursor exactly there
        const line = lines[lineNumber];
        const match = line.match(/(?:<br\s*\/?>\s*)*<!--ANKI_NOTE_ID:\d+-->/i);
        const column = match ? match.index || 0 : 0;

        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (view && view.editor) { // only if in edit mode
          view.editor.setCursor(lineNumber, column);
          view.editor.scrollIntoView({ from: { line: lineNumber, ch: 0 }, to: { line: lineNumber, ch: 0 } }, true);
        }
      }
    }
  }

  onunload() {
    this.tableToggle?.onUnload();
  }

  private async loadSettings(): Promise<void> {
    const data = (await this.loadData()) as Partial<SimpleAnkiSyncSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...data };
  }

  public async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  public applyRowToggleSettings(): void {
    this.tableToggle?.updateSettings(this.settings);
    this.tableToggle?.applySettings();
  }

  // Splits a table row into its cells
  private splitTableRow(row: string): string[] {
    const clean = row.trim().replace(/^\||\|$/g, '');
    const cells: string[] = [];
    let buf = '';

    let inBrackets = false;    // [[...]]
    let inInlineMath = false;  // $...$
    let inBlockMath = false;   // $$...$$

    for (let i = 0; i < clean.length; i++) {
      if (!inInlineMath && clean.slice(i, i + 2) === '$$') {
        inBlockMath = !inBlockMath;
        buf += '$$';
        i++;
        continue;
      }
      if (!inBlockMath && clean[i] === '$') {
        inInlineMath = !inInlineMath;
        buf += '$';
        continue;
      }
      if (!inBrackets && clean.slice(i, i + 2) === '[[') {
        inBrackets = true;
        buf += '[[';
        i++;
        continue;
      }
      if (inBrackets && clean.slice(i, i + 2) === ']]') {
        inBrackets = false;
        buf += ']]';
        i++;
        continue;
      }

      const ch = clean[i];
      if (ch === '\\' && clean[i + 1] === '|') {
        buf += '|';
        i++;
        continue;
      }
      if (ch === '|' && !inBrackets && !inInlineMath && !inBlockMath) {
        cells.push(buf.trim());
        buf = '';
        continue;
      }

      buf += ch;
    }

    cells.push(buf.trim());
    return cells.filter((c) => c !== '' || cells.length === 1);
  }

  private extractInlineNoteId(back: string): { noteId?: number; cleanedBack: string } {
    const match = back.match(NOTE_ID_COMMENT);
    if (!match) {
      return { cleanedBack: back };
    }

    const noteId = parseInt(match[1], 10);
    const trailingPattern = new RegExp(
      `(?:<br\\s*\\/?>\\s*)*${NOTE_ID_COMMENT.source}\\s*$`,
      'i'
    );
    let cleanedBack = back;

    if (trailingPattern.test(cleanedBack)) {
      cleanedBack = cleanedBack.replace(trailingPattern, '');
      cleanedBack = cleanedBack.replace(/\s+$/, '');
    } else {
      const inlinePattern = new RegExp(NOTE_ID_COMMENT.source, 'g');
      cleanedBack = cleanedBack.replace(inlinePattern, '');
    }

    return { noteId, cleanedBack };
  }

  private appendNoteIdToRow(row: string, noteId: number): string {
    if (NOTE_ID_COMMENT.test(row)) {
      return row;
    }

    const match = row.match(/^(\s*\|)(.*)(\|\s*)$/);
    if (!match) {
      return row;
    }

    const [, left, cell, right] = match;
    const trimmedCell = cell.replace(/\s+$/, '');
    const spacer = trimmedCell.length ? '<br><br>' : '';
    const updatedCell = `${trimmedCell}${spacer}<!--ANKI_NOTE_ID:${noteId}-->`;
    return `${left}${updatedCell}${right}`;
  }

  private stripNoteIdFromCell(
    cell: string,
    noteId?: number
  ): { updatedCell: string; removed: boolean } {
    if (!cell.includes('ANKI_NOTE_ID')) {
      return { updatedCell: cell, removed: false };
    }
    if (noteId && !cell.includes(`<!--ANKI_NOTE_ID:${noteId}-->`)) {
      return { updatedCell: cell, removed: false };
    }

    const idPattern = noteId
      ? `<!--ANKI_NOTE_ID:${noteId}-->`
      : NOTE_ID_COMMENT.source;
    const trailingPattern = new RegExp(
      `(?:<br\\s*\\/?>\\s*)*${idPattern}\\s*$`,
      'i'
    );
    let updatedCell = cell;

    if (trailingPattern.test(updatedCell)) {
      const trimmed = updatedCell.replace(trailingPattern, '').replace(/\s+$/, '');
      return { updatedCell: trimmed, removed: trimmed !== cell };
    }

    const inlinePattern = noteId
      ? new RegExp(`<!--ANKI_NOTE_ID:${noteId}-->`, 'g')
      : new RegExp(NOTE_ID_COMMENT.source, 'g');
    updatedCell = updatedCell.replace(inlinePattern, '');
    return { updatedCell, removed: updatedCell !== cell };
  }

  private stripNoteIdFromLine(
    line: string,
    noteId?: number
  ): { updatedLine: string; removed: boolean; removeLine: boolean } {
    if (!line.includes('ANKI_NOTE_ID')) {
      return { updatedLine: line, removed: false, removeLine: false };
    }

    const trimmed = line.trim();
    const linePattern = noteId
      ? new RegExp(`^<!--ANKI_NOTE_ID:${noteId}-->$`)
      : new RegExp(`^${NOTE_ID_COMMENT.source}$`);
    if (linePattern.test(trimmed)) {
      return { updatedLine: '', removed: true, removeLine: true };
    }

    const rowMatch = line.match(/^(\s*\|)(.*)(\|\s*)$/);
    if (rowMatch) {
      const [, left, cell, right] = rowMatch;
      const { updatedCell, removed } = this.stripNoteIdFromCell(cell, noteId);
      if (removed) {
        return {
          updatedLine: `${left}${updatedCell}${right}`,
          removed: true,
          removeLine: false,
        };
      }
    }

    const inlinePattern = noteId
      ? new RegExp(`<!--ANKI_NOTE_ID:${noteId}-->`, 'g')
      : new RegExp(NOTE_ID_COMMENT.source, 'g');
    const updatedLine = line.replace(inlinePattern, '');
    return { updatedLine, removed: updatedLine !== line, removeLine: false };
  }

  // Parses the content of a file and extracts notes and deck name
  private parseNotesFromContent(
    content: string,
    file: TFile
  ): { notes: ObsidianNote[]; deckName: string | null } {
    const tagMatch = content.match(DECK_TAG);
    const deckName = tagMatch?.[1]?.replace(/\//g, '::') ?? null;
    const notes: ObsidianNote[] = [];
    const lines = content.split('\n');

    for (let i = 0; i < lines.length - 2; i++) {
      const h = lines[i];
      const sep = lines[i + 1];
      const d = lines[i + 2];

      if (
        h.trim().startsWith('|') &&
        sep.match(/^\|\s*-{3,}\s*\|$/) &&
        d.trim().startsWith('|')
      ) {
        const headerCells = this.splitTableRow(h);
        const dataCells = this.splitTableRow(d);
        if (headerCells.length !== 1 || dataCells.length !== 1) {
          i++;
          continue;
        }

        const nextLine = lines[i + 3];
        if (nextLine?.trim().startsWith('|')) {
          i++;
          continue;
        }

        let existingId: number | undefined;
        let endLine = i + 2;

        const inlineId = this.extractInlineNoteId(dataCells[0]);
        dataCells[0] = inlineId.cleanedBack;
        if (inlineId.noteId) {
          existingId = inlineId.noteId;
        } else {
          const maybeComment = lines[i + 3];
          const idMatch = maybeComment?.match(NOTE_ID_COMMENT);
          if (idMatch) {
            existingId = parseInt(idMatch[1], 10);
            endLine = i + 3;
          }
        }

        notes.push({
          sourceId: `${file.path}-${i}`,
          front: headerCells[0],
          back: dataCells[0],
          noteId: existingId,
          startLine: i,
          endLine,
        });

        i = endLine;
      }
    }

    return { notes, deckName };
  }

  private async processMedia(
    text: string,
    file: TFile
  ): Promise<ProcessedMediaResult> {
    let out = text;
    const uploads: { ankiFileName: string; dataBase64: string }[] = [];

    const matches = Array.from(text.matchAll(MEDIA_EMBED));
    for (const m of matches) {
      const [md, rawLinkpath, size] = m;
      const { path: linkPath, subpath } = parseLinktext(rawLinkpath);
      const mediaFile = this.app.metadataCache.getFirstLinkpathDest(
        linkPath,
        file.path
      );
      if (!(mediaFile instanceof TFile)) continue;

      // Audio: emit [sound:...] (parsed by Anki before HTML, so no URL-encoding).
      if (AUDIO_EXTENSIONS.has(mediaFile.extension.toLowerCase())) {
        const buffer = await this.app.vault.readBinary(mediaFile);
        uploads.push({
          ankiFileName: mediaFile.name,
          dataBase64: arrayBufferToBase64(buffer),
        });
        out = out.replace(md, `[sound:${mediaFile.name}]`);
        continue;
      }

      let dataBase64 = '';
      let ankiFileName = mediaFile.name;

      if (isExcalidrawFile(mediaFile)) {
        try {
          const { blob, fragmentSuffix } = await renderExcalidrawPng(mediaFile, subpath);
          dataBase64 = arrayBufferToBase64(await blob.arrayBuffer());
          const rand = Math.floor(Math.random() * 10000000);
          ankiFileName = `${mediaFile.basename}${fragmentSuffix}_${rand}.png`;
        } catch (e) {
          console.error('Simple Anki Sync: Failed to generate PNG from Excalidraw file', e);
          // Fallback so the card still syncs (the broken binary just won't render).
          const buffer = await this.app.vault.readBinary(mediaFile);
          dataBase64 = arrayBufferToBase64(buffer);
        }
      } else {
        const buffer = await this.app.vault.readBinary(mediaFile);
        dataBase64 = arrayBufferToBase64(buffer);
      }

      uploads.push({
        ankiFileName,
        dataBase64,
      });

      // Anki requires URL encoding for filenames with spaces in the img src tag
      const encodedFileName = encodeURIComponent(ankiFileName);

      const tag = size
        ? `<img src="${encodedFileName}" width="${size}">`
        : `<img src="${encodedFileName}">`;
      out = out.replace(md, tag);
    }

    return { content: out, mediaToUpload: uploads };
  }

  private convertLatexDelimiters(text: string): string {
    let tmp = text.replace(BLOCK_LATEX, '\\[$1\\]');
    return tmp.replace(INLINE_LATEX, '\\($1\\)');
  }

  private convertMarkdownBoldToHtml(text: string): string {
    // Convert Markdown bold (**text**) to HTML bold (<b>text</b>)
    return text.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
  }

  async syncFile(file: TFile, silent = false): Promise<number[]> {
    // Check AnkiConnect availability before syncing
    if (!(await this.anki.verifyConnection())) {
      new Notice('AnkiConnect is not available. Please make sure Anki is running and AnkiConnect is installed.');
      return [];
    }

    if (!silent) new Notice(`Syncing ${file.basename}...`);
    const orig = await this.app.vault.read(file);
    const { notes, deckName } = this.parseNotesFromContent(orig, file);
    if (!deckName) {
      if (!silent) new Notice(`No #anki/deck tag found in ${file.basename}. Skipping.`);
      return [];
    }
    await this.anki.createDeck(deckName);

    const existingIds: number[] = [];
    for (const m of orig.matchAll(NOTE_ID_COMMENT_GLOBAL)) existingIds.push(+m[1]);

    const lines = orig.split('\n');
    const newIds: number[] = [];

    for (const note of notes) {
      // Media
      const frontMed = await this.processMedia(note.front, file);
      const backMed = await this.processMedia(note.back, file);
      for (const u of [...frontMed.mediaToUpload, ...backMed.mediaToUpload]) {
        await this.anki.storeMediaBase64(u.ankiFileName, u.dataBase64);
      }

      // LaTeX
      let frontHtml = this.convertLatexDelimiters(frontMed.content);
      let backHtml = this.convertLatexDelimiters(backMed.content);

      // Convert Markdown bold to HTML bold
      frontHtml = this.convertMarkdownBoldToHtml(frontHtml);
      backHtml = this.convertMarkdownBoldToHtml(backHtml);

      // Obsidian-Link
      const vault = this.app.vault.getName();
      let url = '';
      if (note.noteId) {
        url = `obsidian://simple-anki-sync?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file.path)}&noteId=${note.noteId}`;
      } else {
        url = `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file.path)}`;
      }

      backHtml += `<br><small><a href="${url}" style="text-decoration:none;color:grey;font-size:0.8em;">Obsidian Note</a></small>`;

      const fields = { Front: frontHtml, Back: backHtml };

      if (note.noteId) {
        await this.anki.updateNote(note.noteId, fields);
        newIds.push(note.noteId);
        // changeDeck/cardsInfo take card IDs, which are not guaranteed to equal the note ID
        const [noteInfo] = await this.anki.fetchNotesInfo([note.noteId]);
        const cardIds = noteInfo?.cards ?? [];
        if (cardIds.length) {
          const info = await this.anki.fetchCardInfo(cardIds);
          if (info.some(c => c.deckName !== deckName)) {
            await this.anki.changeDeck(cardIds, deckName);
          }
        }
      } else {
        const created = await this.anki.addNote(deckName, this.settings.defaultModel || 'Basic', fields);
        if (created) {
          newIds.push(created);
          const dataRowIndex = note.startLine + 2;
          const updatedRow = this.appendNoteIdToRow(lines[dataRowIndex], created);
          lines[dataRowIndex] = updatedRow;

          // Replace the fallback URL with the precise custom protocol URL now that we have an ID
          const newUrl = `obsidian://simple-anki-sync?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file.path)}&noteId=${created}`;
          const updatedBackHtml = backHtml.replace(url, newUrl);
          await this.anki.updateNote(created, { Front: frontHtml, Back: updatedBackHtml });
        }
      }
    }

    // Remove old IDs and Anki-Cards
    const toDelete = existingIds.filter(id => !newIds.includes(id));
    if (toDelete.length) {
      await this.anki.deleteNotes(toDelete);
      for (const id of toDelete) {
        for (let idx = lines.length - 1; idx >= 0; idx--) {
          const result = this.stripNoteIdFromLine(lines[idx], id);
          if (!result.removed) continue;
          if (result.removeLine) {
            lines.splice(idx, 1);
          } else {
            lines[idx] = result.updatedLine;
          }
        }
      }
    }

    const updated = lines.join('\n');
    if (updated !== orig) {
      await this.app.vault.modify(file, updated);
    }
    if (!silent) new Notice(`${file.basename} synced.`);
    return newIds;
  }

  async syncVault(): Promise<void> {
    // Check AnkiConnect availability before vault sync
    if (!(await this.anki.verifyConnection())) {
      new Notice('AnkiConnect is not available. Please make sure Anki is running and AnkiConnect is installed.');
      return;
    }

    new Notice('Starting vault sync. This may take a while...');
    const files = this.app.vault.getMarkdownFiles();
    for (const f of files) {
      try {
        await this.syncFile(f, true);
      } catch (e) {
        console.error(`Error in vault sync for ${f.path}:`, e);
        new Notice(`Error syncing ${f.basename}. See console for Details.`);
      }
    }
    new Notice('Vault sync complete.');
  }

  async unSyncFile(file: TFile, silent = false): Promise<void> {
    // Check AnkiConnect availability before syncing
    if (!(await this.anki.verifyConnection())) {
      new Notice('AnkiConnect is not available. Please make sure Anki is running and AnkiConnect is installed.');
      return;
    }

    if (!silent) new Notice(`Unsyncing ${file.basename}...`);
    const orig = await this.app.vault.read(file);
    const existingIds: number[] = [];
    for (const m of orig.matchAll(NOTE_ID_COMMENT_GLOBAL)) existingIds.push(+m[1]);
    const lines = orig.split('\n');

    // Remove all IDs and Anki-Cards
    if (existingIds.length) {
      await this.anki.deleteNotes(existingIds);
      const cleaned: string[] = [];
      for (const line of lines) {
        const result = this.stripNoteIdFromLine(line);
        if (result.removeLine) {
          continue;
        }
        cleaned.push(result.updatedLine);
      }
      lines.length = 0;
      lines.push(...cleaned);
    }

    const updated = lines.join('\n');
    if (updated !== orig) {
      await this.app.vault.modify(file, updated);
    }
    if (!silent) new Notice(`${file.basename} successfully unsynced`);
    return;
  }
}
