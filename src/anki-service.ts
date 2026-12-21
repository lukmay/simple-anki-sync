import { Notice } from 'obsidian';

const ANKI_CONNECT_URL = 'http://127.0.0.1:8765';
const MANAGED_NOTE_TAG = 'obsidian_simple_anki_sync_created';

type AnkiParams = Record<string, unknown>;

interface AnkiResponse {
  result: unknown;
  error: string | null;
}

export interface AnkiNoteInfo {
  noteId: number;
  modelName: string;
  tags: string[];
  cards: number[];
  fields: Record<string, { value: string; order: number }>;
}

export interface AnkiCardInfo {
  deckName: string;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sendRequest<T>(action: string, params: AnkiParams = {}): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.addEventListener('error', () =>
      reject(new Error('Failed to issue request to AnkiConnect. Is Anki running?'))
    );
    xhr.addEventListener('load', () => {
      let resp: AnkiResponse;
      try {
        resp = JSON.parse(xhr.responseText) as AnkiResponse;
      } catch (err) {
        console.error('Failed to parse AnkiConnect response:', err);
        reject(new Error('Failed to parse AnkiConnect response.'));
        return;
      }
      if (resp.error) {
        console.error('AnkiConnect Error:', resp.error);
        reject(new Error(`AnkiConnect error: ${resp.error}`));
      } else {
        resolve(resp.result as T);
      }
    });
    xhr.open('POST', ANKI_CONNECT_URL);
    xhr.send(JSON.stringify({ action, version: 6, params }));
  });
}

export class AnkiService {
  async verifyConnection(): Promise<boolean> {
    try {
      await sendRequest<unknown>('requestPermission');
      const decks = await sendRequest<unknown>('deckNames');
      return Array.isArray(decks);
    } catch (err) {
      new Notice('AnkiConnect connection failed. Is Anki open with AnkiConnect installed?');
      console.error('verifyConnection error:', err);
      return false;
    }
  }

  async createDeck(name: string): Promise<void> {
    try {
      await sendRequest<unknown>('createDeck', { deck: name });
    } catch (err) {
      if (err instanceof Error && err.message.includes('deck already exists')) return;
      new Notice(`Could not create deck "${name}".`);
      console.error(err);
    }
  }

  async addNote(
    deck: string,
    model: string,
    fields: Record<string, string>,
    tags: string[] = []
  ): Promise<number | null> {
    try {
      const allTags = [...tags, MANAGED_NOTE_TAG];
      const result = await sendRequest<unknown>('addNote', {
        note: { deckName: deck, modelName: model, fields, tags: allTags },
      });
      if (typeof result === 'number') return result;
      new Notice('AnkiConnect did not return a valid note ID.');
      return null;
    } catch (err) {
      const msg = errorMessage(err);
      if (msg.includes('cannot create note because it is empty')) {
        new Notice(`Note type "${model}" has incompatible fields. Only types with "Front" and "Back" fields are supported.`);
      } else {
        new Notice(`Failed to add note: ${msg}`);
      }
      console.error(err);
      return null;
    }
  }

  async updateNote(noteId: number, fields: Record<string, string>): Promise<void> {
    try {
      await sendRequest<unknown>('updateNoteFields', {
        note: { id: noteId, fields },
      });
      // Ensure our tag persists
      const infos = await this.fetchNotesInfo([noteId]);
      if (infos[0] && !infos[0].tags.includes(MANAGED_NOTE_TAG)) {
        await sendRequest<unknown>('updateNoteTags', {
          note: noteId,
          tags: [...infos[0].tags, MANAGED_NOTE_TAG],
        });
      }
    } catch (err) {
      new Notice(`Failed to update note ${noteId}: ${errorMessage(err)}`);
      console.error(err);
    }
  }

  async deleteNotes(ids: number[]): Promise<void> {
    if (!ids.length) return;
    try {
      await sendRequest<unknown>('deleteNotes', { notes: ids });
      new Notice(`Deleted ${ids.length} note(s) from Anki.`);
    } catch (err) {
      new Notice(`Could not delete notes: ${errorMessage(err)}`);
      console.error(err);
    }
  }

  async fetchNotesInfo(ids: number[]): Promise<AnkiNoteInfo[]> {
    if (!ids.length) return [];
    try {
      return await sendRequest<AnkiNoteInfo[]>('notesInfo', { notes: ids });
    } catch (err) {
      new Notice('Failed to fetch note info from Anki.');
      console.error(err);
      return [];
    }
  }

  async changeDeck(cardIds: number[], deckName: string): Promise<boolean> {
    try {
      const ok = await sendRequest<unknown>('changeDeck', { cards: cardIds, deck: deckName });
      return ok === true;
    } catch (err) {
      new Notice(`Failed to move card(s): ${errorMessage(err)}`);
      console.error(err);
      return false;
    }
  }

  async fetchCardInfo(cardIds: number[]): Promise<AnkiCardInfo[]> {
    try {
      return await sendRequest<AnkiCardInfo[]>('cardsInfo', { cards: cardIds });
    } catch (err) {
      new Notice(`cardsInfo error: ${errorMessage(err)}`);
      console.error(err);
      return [];
    }
  }

  async getModelNames(): Promise<string[]> {
    return sendRequest<string[]>('modelNames');
  }

  async storeMediaBase64(
    filename: string,
    data: string
  ): Promise<string | null> {
    try {
      const result = await sendRequest<unknown>('storeMediaFile', {
        filename,
        data, // the base64 payload
      });
      return typeof result === 'string' ? result : filename;
    } catch (err) {
      new Notice(`Failed to store media "${filename}": ${errorMessage(err)}`);
      console.error(err);
      return null;
    }
  }
}
